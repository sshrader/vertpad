'use strict';
// Vert Pad: launch a coin on Raydium LaunchLab or pump.fun. The launcher uploads the images, signs everything from their own wallet and pays the fees.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const art = require('./og');
const chain = require('./chain');
const ai = require('./ai');
const { coinNotes } = require('./notes');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const INDEX = path.join(__dirname, 'index.html');
const COIN_PAGE = path.join(__dirname, 'coin.html');

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const CHALLENGE_TTL = 5 * 60 * 1000;
const HOLD_TTL = 15 * 60 * 1000; // how long a launch session lasts
const MAX_BATCH = 1; // coins per launch session: one at a time
// Raydium's own platform config. Used until the owner makes Vert Pad's own (admin page) and sets PLATFORM_ID.
const RAYDIUM_PLATFORM = { mainnet: '4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4', devnet: '2Jx4KTDrVSdWNazuGpcA8n3ZLTRGGBDxAWhuKe2Xcj2a' };
const RETRY_MS = Number(process.env.LAUNCH_RETRY_MS) || 1500; // wait between looks for a fresh launch on the chain

// 100 basis points is 1% of the creator fees. Never more than 10%.
function pumpShare() {
  const wallet = (process.env.PLATFORM_WALLET || '').trim(), raw = (process.env.PUMP_PLATFORM_BPS || '').trim();
  if (!B58_RE.test(wallet)) return null;
  const bps = /^\d+$/.test(raw) ? Number(raw) : 100;
  return { wallet, bps: Math.max(1, Math.min(1000, bps)) };
}

// Settings are read on each request so they can be changed in Railway without code edits.
const cfg = () => ({
  // Devnet unless CLUSTER=mainnet, so a missing setting can never spend real SOL.
  cluster: process.env.CLUSTER === 'mainnet' ? 'mainnet' : 'devnet',
  rpc: (process.env.RPC_URL || '').trim(),
    tokenCa: B58_RE.test((process.env.TOKEN_CA || '').trim()) ? process.env.TOKEN_CA.trim() : '',
  platformId: B58_RE.test((process.env.PLATFORM_ID || '').trim()) ? process.env.PLATFORM_ID.trim() : '',
  maxBuy: process.env.CLUSTER === 'mainnet' ? 10 : 5,
  // pump.fun: the wallet that receives Vert Pad's share of each coin's creator fees. pump.fun launches are off without it.
  pump: pumpShare(),
  // The founder wallet: its mainnet launches open GMGN.
  founderWallet: B58_RE.test((process.env.FOUNDER_WALLET || '').trim()) ? process.env.FOUNDER_WALLET.trim() : '',
});
// Each network reads from its own endpoint. RPC_URL is for mainnet only, so a mainnet key is never used to read devnet.
// Set DEVNET_RPC_URL to use a private devnet endpoint; otherwise the public one is used.
const devnetRpc = () => { const u = (process.env.DEVNET_RPC_URL || '').trim(); return /^https?:\/\//.test(u) ? u : ''; };
const rpcUrl = (c) => {
  if (c.cluster === 'devnet') return devnetRpc() || 'https://api.devnet.solana.com';
  return /^https?:\/\//.test(c.rpc) ? c.rpc : 'https://api.mainnet-beta.solana.com';
};

function b58decode(str) {
  const bytes = [];
  for (const ch of str) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error('Invalid base58.');
    let carry = v;
    for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry >>= 8; }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of str) { if (ch === '1') bytes.push(0); else break; }
  return Buffer.from(bytes.reverse());
}

function verifySignature(wallet, message, sigB64) {
  try {
    const pub = b58decode(wallet);
    const sig = Buffer.from(String(sigB64), 'base64');
    if (pub.length !== 32 || sig.length !== 64) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, pub]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(message, 'utf8'), key, sig);
  } catch (e) { return false; }
}

const challenges = new Map();
function challengeMessage(wallet, nonce, expires) {
  return 'Vert Pad Launch\nSign to prove you own this wallet. This sends no transaction and costs nothing.\nWallet: ' + wallet + '\nNonce: ' + nonce + '\nExpires: ' + new Date(expires).toISOString();
}

const hits = new Map();
function limited(key, max, peek) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < 3600 * 1000);
  if (recent.length >= max) { hits.set(key, recent); return true; }
  if (peek) { hits.set(key, recent); return false; }
  recent.push(now); hits.set(key, recent);
  return false;
}
// Railway puts the real client last in X-Forwarded-For; earlier entries can be forged.
function clientIp(req) {
  const parts = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return parts[parts.length - 1] || req.socket.remoteAddress || 'unknown';
}

async function rpc(c, method, params, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(rpcUrl(c), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      if (r.status === 429 || r.status >= 500) { last = new Error('RPC ' + r.status); await new Promise((ok) => setTimeout(ok, 400 * (i + 1))); continue; }
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || 'RPC error');
      return j.result;
    } catch (e) { last = e; await new Promise((ok) => setTimeout(ok, 400 * (i + 1))); }
  }
  throw last || new Error('RPC failed');
}

function send(res, status, body, headers) {
  if (Buffer.isBuffer(body)) { res.writeHead(status, Object.assign({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }, headers || {})); return res.end(body); }
  const isStr = typeof body === 'string';
  res.writeHead(status, Object.assign({
    'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  }, headers || {}));
  res.end(isStr ? body : JSON.stringify(body));
}

function readBody(req, max) {
  const limit = max || 4096;
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Request is too large.'), { status: 413 })); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function jsonBody(req, res, max) {
  try { const j = JSON.parse(await readBody(req, max)); if (j && typeof j === 'object') return j; } catch (e) { if (e.status) { send(res, e.status, { error: e.message }); return undefined; } }
  send(res, 400, { error: 'Body must be a JSON object.' });
  return undefined;
}

async function challenge(req, res) {
  if (limited('ch:' + clientIp(req), 60)) return send(res, 429, { error: 'Too many requests. Try again later.' });
  const body = await jsonBody(req, res); if (!body) return;
  if (typeof body.wallet !== 'string' || !B58_RE.test(body.wallet)) return send(res, 400, { error: 'Wallet address looks wrong.' });
  const now = Date.now();
  for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
  if (challenges.size > 5000) return send(res, 503, { error: 'Busy. Try again in a minute.' });
  const nonce = crypto.randomBytes(16).toString('hex');
  const expires = now + CHALLENGE_TTL;
  challenges.set(nonce, { wallet: body.wallet, expires });
  send(res, 200, { nonce, message: challengeMessage(body.wallet, nonce, expires) });
}


// ---- Launches: the coins launched here, plus the launch sessions that are open right now ----
// Devnet and mainnet keep separate books, so test launches never show up on the real list.
const bookFile = (c) => path.join(DATA_DIR, 'launches-' + c.cluster + '.json');
function loadBook(c) {
  let d; try { d = JSON.parse(fs.readFileSync(bookFile(c), 'utf8')); } catch (e) { d = {}; }
  d.launched = d.launched || {}; d.holds = d.holds || {};
  const now = Date.now();
  for (const k of Object.keys(d.holds)) if (d.holds[k].until < now) delete d.holds[k];
  return d;
}
function saveBook(c, d) { const f = bookFile(c); fs.writeFileSync(f + '.tmp', JSON.stringify(d)); fs.renameSync(f + '.tmp', f); }
const holdFor = (d, token) => { for (const k of Object.keys(d.holds)) if (d.holds[k].token === token) return { slot: k, hold: d.holds[k] }; return null; };
const nextId = (d) => String(Object.keys(d.launched).reduce((m, k) => Math.max(m, Number(k) || 0), 0) + 1);
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#b6f23a"/><rect x="12" y="38" width="8" height="14" rx="4" fill="#07110d"/><rect x="24" y="28" width="8" height="24" rx="4" fill="#07110d"/><rect x="36" y="18" width="8" height="34" rx="4" fill="#07110d"/><circle cx="52" cy="13" r="5" fill="#07110d"/></svg>';
const shortAddr = (a) => a.slice(0, 4) + '…' + a.slice(-4);

// BTC / SOL spot prices for the header ticker (cached 30s, tries several free sources)
let PRICES = { t: 0, v: null };
async function fetchPrices() {
  const get = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  const tries = [
    async () => { const [b, s] = await Promise.all([get('https://api.coinbase.com/v2/prices/BTC-USD/spot'), get('https://api.coinbase.com/v2/prices/SOL-USD/spot')]); return { btc: +b.data.amount, sol: +s.data.amount }; },
    async () => { const j = await get('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,solana&vs_currencies=usd'); return { btc: +j.bitcoin.usd, sol: +j.solana.usd }; },
    async () => { const [b, s] = await Promise.all([get('https://api.binance.us/api/v3/ticker/price?symbol=BTCUSDT'), get('https://api.binance.us/api/v3/ticker/price?symbol=SOLUSDT')]); return { btc: +b.price, sol: +s.price }; },
  ];
  for (const t of tries) { try { const v = await t(); if (v.btc > 0 && v.sol > 0) return v; } catch (e) {} }
  return null;
}
async function pricesApi(res) {
  if (!PRICES.v || Date.now() - PRICES.t > 30000) {
    const v = await fetchPrices();
    if (v) PRICES = { t: Date.now(), v };
    else if (!PRICES.v) PRICES.t = Date.now() - 20000; // retry again in ~10s
  }
  const body = PRICES.v ? { btc: PRICES.v.btc, sol: PRICES.v.sol, t: PRICES.t } : { btc: null, sol: null, t: 0 };
  return send(res, 200, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}

const venueOf = (r) => (r.venue === 'pump' ? 'pump' : 'launchlab'); // coins listed before pump.fun was added have no venue
const platformFor = (c) => c.platformId || RAYDIUM_PLATFORM[c.cluster];
function stateApi(res, wallet) {
  const c = cfg(), d = loadBook(c);
  const list = Object.keys(d.launched).map((k) => d.launched[k]).sort((x, y) => y.at - x.at);
  send(res, 200, {
    cluster: c.cluster, maxBuy: c.maxBuy, maxBatch: MAX_BATCH, ai: ai.enabled(), count: list.length, ca: c.tokenCa || null,
    program: chain.PROGRAMS[c.cluster], platformId: platformFor(c), ownPlatform: !!c.platformId, pump: c.pump, devnetProxy: c.cluster === 'devnet' && !!devnetRpc(),
    launches: list.slice(0, 50).map((r) => ({ venue: venueOf(r), name: r.name, symbol: r.symbol, mint: r.mint, at: r.at, dev: r.wallet ? shortAddr(r.wallet) : '', image: r.img || '' })),
    mine: B58_RE.test(wallet || '') ? list.filter((r) => r.wallet === wallet).map((r) => ({ mint: r.mint, symbol: r.symbol, name: r.name, venue: venueOf(r), shareBps: r.shareBps || 0 })) : [],
    founder: c.founderWallet ? { short: shortAddr(c.founderWallet) } : null,
  });
}

// ---- AI ideas ----
// Shared gate: the feature is on, the request is JSON from a page (other sites cannot send that without permission), and limits hold.
async function aiGate(req, res, kind, perHour) {
  if (!ai.enabled()) { send(res, 503, { error: 'AI ideas are not set up on this site.' }); return null; }
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { send(res, 415, { error: 'Send JSON.' }); return null; }
  if (limited(kind + ':' + clientIp(req), perHour)) { send(res, 429, { error: 'You have used the AI a lot this hour. Try again later.' }); return null; }
  return await jsonBody(req, res, 2000) || null;
}
const spent = (res) => send(res, 429, { error: 'The AI has reached its limit for today. You can still fill in coins yourself.' });
// A ticker for a typed name must come from it: same first letter as one of its words, and its letters in order.
function fromName(symbol, name) {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean), flat = words.join(''), s = symbol.replace(/\d+$/, '') || symbol;
  if (!flat) return true; // a name with no latin letters or digits gives nothing to compare with
  if (!words.some((w) => w[0] === s[0])) return false;
  let at = 0;
  return [...s].every((ch) => (at = flat.indexOf(ch, at) + 1) > 0);
}
// Plain tickers made from the name, used when the AI strays from it.
function nameTickers(name) {
  const words = name.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean), flat = words.join('');
  const bare = flat.slice(0, 1) + flat.slice(1).replace(/[AEIOU]/g, '');
  const all = [flat.slice(0, 10), bare.slice(0, 5), flat.slice(0, 4), words.map((w) => w[0]).join('') + words[words.length - 1]?.slice(1, 4), flat.slice(0, 5), flat.slice(0, 3)];
  return [...new Set(all.map((t) => String(t || '').slice(0, 10)).filter((t) => t.length >= 2))];
}
async function aiIdeas(req, res) {
  const b = await aiGate(req, res, 'ideas', 20); if (!b) return;
  // keepName: "idea" is the launcher's own coin name, which stays exactly as typed.
  const keep = b.keepName === true ? { about: text(b.about, 300) } : null;
  const idea = text(b.idea, keep ? 32 : 300);
  if (idea.length < (keep ? 1 : 3)) return send(res, 400, { error: keep ? 'Type the coin name first.' : 'Describe your idea in a few words.' });
  if (badWords(idea) || (keep && badWords(keep.about))) return send(res, 400, { error: 'That description is not allowed here.' });
  if (!ai.takeQuota(DATA_DIR, 'ideas')) return spent(res);
  try {
    const seen = new Set();
    const raw = await ai.ideas(idea, keep);
    const coins = raw.map((c) => ({ name: keep ? idea : text(c.name, 32), symbol: text(c.ticker, 20).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10), description: text(c.description, 500), logo: text(c.logo, 300) }))
      .filter((c) => c.name && c.symbol && (!keep || fromName(c.symbol, idea)) && !badWords(c.name) && !badWords(c.symbol) && !badWords(c.description) && !seen.has(c.symbol) && seen.add(c.symbol)).slice(0, 3);
    if (keep) {
      for (const symbol of nameTickers(idea)) {
        if (coins.length >= 3) break;
        if (!seen.has(symbol) && !badWords(symbol) && seen.add(symbol)) coins.push({ name: idea, symbol, description: keep.about, logo: keep.about || 'an original emblem that suits the name ' + idea });
      }
    }
    if (!coins.length) {
      console.log('ai ideas: all ' + raw.length + ' suggestions were filtered out: ' + JSON.stringify(raw).slice(0, 300));
      return send(res, 502, { error: 'All ' + raw.length + ' suggestions were filtered out (unreadable ticker or a blocked word). Try again.' });
    }
    send(res, 200, { coins });
  } catch (e) { if (!e.expose) throw e; send(res, e.status, { error: e.message }); }
}
async function aiLogo(req, res) {
  const b = await aiGate(req, res, 'logos', 30); if (!b) return;
  const name = text(b.name, 32), brief = text(b.brief, 300);
  if (!name || !brief) return send(res, 400, { error: 'Missing the coin name or logo description.' });
  if (badWords(name) || badWords(brief)) return send(res, 400, { error: 'That description is not allowed here.' });
  if (!ai.takeQuota(DATA_DIR, 'logos')) return spent(res);
  try { send(res, 200, { image: await ai.logo(name, brief) }); }
  catch (e) { if (!e.expose) throw e; send(res, e.status, { error: e.message }); }
}

// Name and ticker rules for an open launchpad. Add more words with BLOCKED_WORDS (comma separated).
const BLOCKED = ['nigg', 'faggot', 'hitler', 'nazi'];
// These hide inside ordinary words ("grape", "for apes"), so they count only as words of their own.
const BLOCKED_ALONE = /(^|[^a-z0-9])(rape[sd]?|raping|rapists?|kikes?|chinks?)(?![a-z0-9])/i;
function badWords(s) {
  const flat = String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const extra = String(process.env.BLOCKED_WORDS || '').toLowerCase().split(',').map((w) => w.replace(/[^a-z0-9]/g, '')).filter(Boolean);
  return BLOCKED_ALONE.test(String(s)) || BLOCKED.concat(extra).some((w) => flat.includes(w));
}

// Step 1: the launcher signs a free message and gets a launch session (a token for the other launch calls).
async function reserve(req, res) {
  if (limited('rs:' + clientIp(req), 30)) return send(res, 429, { error: 'Too many requests. Try again later.' });
  const c = cfg();
  const body = await jsonBody(req, res); if (!body) return;
  const wallet = body.wallet, nonce = body.nonce;
  if (typeof wallet !== 'string' || !B58_RE.test(wallet) || typeof nonce !== 'string') return send(res, 400, { error: 'Missing wallet or nonce.' });
  const ch = challenges.get(nonce);
  challenges.delete(nonce); // one use only
  if (!ch || ch.wallet !== wallet || ch.expires < Date.now()) return send(res, 401, { error: 'That sign-in expired. Press the button again.' });
  if (!verifySignature(wallet, challengeMessage(wallet, nonce, ch.expires), body.signature)) return send(res, 401, { error: 'The signature did not match this wallet.' });
  const d = loadBook(c);
  // A wallet keeps one session at a time, so asking again replaces it.
  for (const k of Object.keys(d.holds)) if (d.holds[k].wallet === wallet) delete d.holds[k];
  const token = crypto.randomBytes(24).toString('hex'), key = 'h' + crypto.randomBytes(6).toString('hex');
  d.holds[key] = { wallet, token, until: Date.now() + HOLD_TTL, pending: {} };
  saveBook(c, d);
  send(res, 200, { token, founder: !!c.founderWallet && wallet === c.founderWallet, expires: d.holds[key].until, cluster: c.cluster });
}

// The launcher's token (from reserve) is what lets them use the other launch calls. It names one wallet.
function authHold(req, res) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const c = cfg(), d = loadBook(c);
  const f = token.length >= 32 ? holdFor(d, token) : null;
  if (!f) { send(res, 401, { error: 'Your launch session expired. Press Review Coin Launch again.' }); return null; }
  return { c, d, slot: f.slot, hold: f.hold };
}

// Step 2: the coin's image, name, ticker and links. The image is the launcher's own, squared to a PNG by their browser.
async function createMetadata(req, res) {
  const a = authHold(req, res); if (!a) return;
  if (limited('md:' + a.hold.wallet, 18)) return send(res, 429, { error: 'Too many tries. Try again later.' });
  const input = await jsonBody(req, res, 1.8 * 1024 * 1024); if (!input) return;
  const m = /^data:image\/png;base64,([A-Za-z0-9+\/=]+)$/.exec(String(input.logo || ''));
  const logo = m ? Buffer.from(m[1], 'base64') : null;
  if (!logo) return send(res, 400, { error: 'Add a coin image first.' });
  if (logo.length < 100 || logo.length > 1.3 * 1024 * 1024 || logo.subarray(0, 4).toString('hex') !== '89504e47') return send(res, 400, { error: 'The coin image must be a PNG under 1 MB.' });
  const iw = logo.readUInt32BE(16), ih = logo.readUInt32BE(20);
  if (iw < 64 || ih < 64 || iw > 1024 || ih > 1024) return send(res, 400, { error: 'The coin image must be between 64 and 1024 px.' });
  const name = text(input.name, 32), symbol = text(input.symbol, 10), description = text(input.description, 500);
  if (!name) return send(res, 400, { error: 'Name is required.' });
  if (!/^[A-Za-z0-9$._-]{1,10}$/.test(symbol)) return send(res, 400, { error: 'Ticker must be 1 to 10 letters or digits.' });
  if (badWords(name) || badWords(symbol) || badWords(description)) return send(res, 400, { error: 'That name, ticker or description is not allowed here.' });
  const twitter = cleanTwitter(input.twitter);
  if (twitter === null) return send(res, 400, { error: 'Twitter must be a handle like @yourcoin, or an x.com profile, post or community link.' });
  const website = cleanWebsite(input.website);
  if (website === null) return send(res, 400, { error: 'Website must be a link starting with https://.' });
  a.hold.pending = a.hold.pending || {};
  const waiting = Object.values(a.hold.pending);
  if (waiting.length >= MAX_BATCH) return send(res, 409, { error: 'One coin per launch. Press Review Launch again to start over.' });
  if (waiting.some((p) => p.symbol.toUpperCase() === symbol.toUpperCase())) return send(res, 409, { error: 'That ticker is already waiting in this launch.' });
  const id = crypto.randomBytes(8).toString('hex');
  const base = baseUrl(req);
  fs.writeFileSync(path.join(IMG_DIR, id + '.png'), logo);
  const imageUrl = base + '/images/' + id + '.png';
  const doc = { name, symbol, description, image: imageUrl, external_url: base };
  if (twitter) doc.twitter = twitter;
  if (website) doc.website = website;
  fs.writeFileSync(path.join(META_DIR, id + '.json'), JSON.stringify(doc, null, 2));
  a.hold.pending[id] = { name, symbol, uri: base + '/metadata/' + id + '.json', img: '/images/' + id + '.png' };
  a.hold.until = Date.now() + HOLD_TTL; // starting the launch refreshes the hold
  saveBook(a.c, a.d);
  send(res, 201, { id, uri: a.hold.pending[id].uri, image: imageUrl });
}

// Reads a launch transaction from the chain and checks it: it succeeded, the new coin signed it, and it is a LaunchLab or
// pump.fun launch of that coin. Returns which, and the wallet that paid for it (the first signer).
async function readTx(c, sig) {
  // Ask the configured node first, then the public one for this network, so one lagging or wrong node cannot block a listing.
  const urls = [rpcUrl(c)];
  const pub = c.cluster === 'devnet' ? 'https://api.devnet.solana.com' : 'https://api.mainnet-beta.solana.com';
  if (!urls.includes(pub)) urls.push(pub);
  const host = (u) => { try { return new URL(u).host; } catch (e) { return 'rpc'; } };
  let tx = null, why = '';
  const until = Date.now() + 30000; // never hold the page longer than this, a slow RPC must not leave the launch log hanging
  for (let i = 0; i < 8 && !tx && Date.now() < until; i++) {
    for (const u of urls) {
      try {
        const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }] }), signal: AbortSignal.timeout(8000) });
        const j = await r.json();
        if (j.error) why = host(u) + ' said: ' + String(j.error.message || 'error').slice(0, 100);
        else if (!j.result) why = host(u) + ' has no record of this transaction yet';
        else { tx = j.result; break; }
      } catch (e) { why = host(u) + ' did not answer (' + String((e && e.message) || e).slice(0, 60) + ')'; }
      console.log('verifyLaunch ' + c.cluster + ': ' + why);
    }
    if (!tx) await new Promise((ok) => setTimeout(ok, RETRY_MS));
  }
  if (tx && tx.meta && tx.meta.err) return { error: 'That transaction failed on ' + c.cluster + ' (' + JSON.stringify(tx.meta.err).slice(0, 80) + '), so there is nothing to list.' };
  if (!tx) return { error: 'Could not find that launch on ' + c.cluster + ' (' + why + '). If it just went through, try again in a few seconds.' };
  const msg = tx.transaction && tx.transaction.message;
  let keys = ((msg && msg.accountKeys) || []).slice();
  if (tx.meta && tx.meta.loadedAddresses) keys = keys.concat(tx.meta.loadedAddresses.writable || [], tx.meta.loadedAddresses.readonly || []);
  const signers = keys.slice(0, (msg && msg.header && msg.header.numRequiredSignatures) || 1);
  return { msg, keys, signers };
}
async function verifyLaunch(c, sig, mint) {
  const t = await readTx(c, sig);
  if (t.error) return t;
  const { msg, keys, signers } = t;
  // The data of one program's instructions.
  const dataOf = (program) => (msg.instructions || []).filter((ix) => keys[ix.programIdIndex] === program).map((ix) => { try { return chain.b58decode(ix.data); } catch (e) { return Buffer.alloc(0); } });
  const program = chain.PROGRAMS[c.cluster];
  if (signers.includes(mint) && keys.includes(program) && keys.includes(chain.poolFor(mint, program))) return { venue: 'launchlab', wallet: signers[0], signers, keys, data: dataOf(program) };
  const created = dataOf(chain.PUMP).filter((d) => d.subarray(0, 8).equals(PUMP_CREATE));
  if (signers.includes(mint) && created.length && keys.includes(chain.curveFor(mint))) return { venue: 'pump', wallet: signers[0], signers, keys, data: created, feeData: dataOf(chain.PUMP_FEES) };
  return { error: 'That transaction is not a LaunchLab or pump.fun launch for this coin.' };
}
const PUMP_CREATE = Buffer.from([214, 144, 76, 236, 95, 139, 49, 180]);
const PUMP_SPLIT = Buffer.from([111, 251, 49, 6, 78, 78, 106, 18]);
// A fee split sent as its own transaction: by the launch wallet, for this coin.
async function verifySplit(c, sig, mint, wallet, share) {
  const t = await readTx(c, sig);
  if (t.error) return false;
  const feeData = (t.msg.instructions || []).filter((ix) => t.keys[ix.programIdIndex] === chain.PUMP_FEES && t.keys[(ix.accounts || [])[4]] === mint)
    .map((ix) => { try { return chain.b58decode(ix.data); } catch (e) { return Buffer.alloc(0); } });
  return t.signers[0] === wallet && hasShare({ wallet, feeData }, share);
}
// True when a transaction set exactly this fee split: the launcher keeps the rest, Vert Pad gets its share.
function hasShare(vr, share) {
  const one = (address, bps) => { const b = Buffer.alloc(34); chain.b58decode(address).copy(b); b.writeUInt16LE(bps, 32); return b; };
  const want = Buffer.concat([PUMP_SPLIT, Buffer.from([2, 0, 0, 0]), one(vr.wallet, 10000 - share.bps), one(share.wallet, share.bps)]);
  return (vr.feeData || []).some((d) => d.equals(want));
}

// Step 3 (after each launch lands): the server checks the transaction on the chain, then lists that coin.
async function launched(req, res) {
  const a = authHold(req, res); if (!a) return;
  if (limited('ln:' + clientIp(req), 60)) return send(res, 429, { error: 'Too many requests. Try again later.' });
  const b = await jsonBody(req, res, 2000); if (!b) return;
  const mint = text(b.mint, 60), sig = text(b.signature, 120), id = text(b.id, 20);
  if (!B58_RE.test(mint) || b58decode(mint).length !== 32) return send(res, 400, { error: 'That is not a valid coin address.' });
  if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(sig)) return send(res, 400, { error: 'That is not a valid transaction signature.' });
  const p = a.hold.pending && Object.prototype.hasOwnProperty.call(a.hold.pending, id) ? a.hold.pending[id] : null;
  if (!p) return send(res, 400, { error: 'That coin is not part of this batch.' });
  if (Object.values(a.d.launched).some((l) => l.mint === mint)) return send(res, 409, { error: 'That coin is already listed.' });
  const vr = await verifyLaunch(a.c, sig, mint);
  if (vr.error) return send(res, 422, { error: vr.error });
  if (vr.wallet !== a.hold.wallet) return send(res, 422, { error: 'That transaction is not a launch by your wallet.' });
  let shareBps = 0;
  if (vr.venue === 'launchlab') {
    if (!vr.keys.includes(platformFor(a.c))) return send(res, 422, { error: 'That coin was not launched on the Vert Pad platform.' });
  } else {
    if (!a.c.pump) return send(res, 422, { error: 'pump.fun launches are not set up on this site.' });
    if (a.c.pump.wallet !== vr.wallet) {
      const splitSig = text(b.splitSignature, 120);
      const ok = hasShare(vr, a.c.pump) || (/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(splitSig) && await verifySplit(a.c, splitSig, mint, vr.wallet, a.c.pump));
      if (!ok) return send(res, 422, { error: 'That launch did not include the Vert Pad creator fee share.' });
      shareBps = a.c.pump.bps;
    }
  }
  if (!vr.data.some((x) => x.includes(Buffer.from(p.uri, 'utf8')))) return send(res, 422, { error: 'That launch used different coin details.' });
  const d = loadBook(a.c); // re-read before writing: other coins of the batch may have just been listed
  if (Object.values(d.launched).some((l) => l.mint === mint)) return send(res, 409, { error: 'That coin is already listed.' });
  const hold = d.holds[a.slot];
  if (!hold || !hold.pending || !hold.pending[id]) return send(res, 409, { error: 'That coin was already handled.' });
  d.launched[nextId(d)] = { venue: vr.venue, shareBps, mint, signature: sig, wallet: a.hold.wallet, name: p.name, symbol: p.symbol, uri: p.uri, img: p.img, at: Date.now(), founder: !!a.c.founderWallet && a.hold.wallet === a.c.founderWallet };
  delete hold.pending[id];
  if (!Object.keys(hold.pending).length) delete d.holds[a.slot];
  saveBook(a.c, d);
  send(res, 200, { ok: true });
}


// ---- A coin's page: what Vert Pad knows (dev, image, links) plus the chain's public numbers, cached briefly ----
const coinCache = new Map();
function findLaunched(c, mint) {
  const d = loadBook(c);
  for (const k of Object.keys(d.launched)) if (d.launched[k].mint === mint) return { slot: k, rec: d.launched[k] };
  return null;
}
async function coinInfo(res, mint) {
  const c = cfg();
  if (!B58_RE.test(mint)) return send(res, 404, { error: 'No such coin.' });
  const f = findLaunched(c, mint);
  if (!f) return send(res, 404, { error: 'That coin was not launched from Vert Pad.' });
  const key = c.cluster + ':' + mint, hit = coinCache.get(key);
  let onchain;
  if (hit && Date.now() - hit.at < 45000) onchain = hit.data;
  else {
    onchain = await chain.coinChain((method, params) => rpc(c, method, params), mint, f.rec.wallet, rpcUrl(c), venueOf(f.rec) === 'pump' ? chain.PUMP : chain.PROGRAMS[c.cluster]);
    coinCache.set(key, { at: Date.now(), data: onchain });
    if (coinCache.size > 200) coinCache.delete(coinCache.keys().next().value);
  }
  let meta = {};
  const mm = /\/metadata\/([a-f0-9]{16})\.json$/.exec(f.rec.uri || '');
  if (mm) { try { meta = JSON.parse(fs.readFileSync(path.join(META_DIR, mm[1] + '.json'), 'utf8')); } catch (e) { /* no metadata file */ } }
  send(res, 200, {
    cluster: c.cluster, mint, venue: venueOf(f.rec), shareBps: f.rec.shareBps || 0, founder: !!f.rec.founder, name: f.rec.name, symbol: f.rec.symbol, dev: f.rec.wallet, image: f.rec.img || '',
    launchedAt: f.rec.at, signature: f.rec.signature,
    description: meta.description || '', twitter: meta.twitter || '', website: meta.website || '', onchain,
    notes: coinNotes(onchain),
  });
}

// Lets the launcher end their session (closed the page, changed their mind).
async function releaseHold(req, res) {
  const a = authHold(req, res); if (!a) return;
  delete a.d.holds[a.slot]; saveBook(a.c, a.d);
  send(res, 200, { ok: true });
}

// Owner only: every launch and open session on this network, for the /admin page.
async function adminState(req, res) {
  if (!guardAdmin(req, res)) return;
  const c = cfg(), d = loadBook(c), now = Date.now();
  const launches = Object.keys(d.launched).sort((x, y) => d.launched[y].at - d.launched[x].at).map((k) => { const L = d.launched[k]; return { id: k, state: 'launched', venue: venueOf(L), shareBps: L.shareBps || 0, name: L.name, symbol: L.symbol, mint: L.mint, dev: L.wallet, at: L.at }; });
  const sessions = Object.keys(d.holds).map((k) => ({ id: k, state: 'held', dev: d.holds[k].wallet, holdSeconds: Math.max(0, Math.round((d.holds[k].until - now) / 1000)) }));
  send(res, 200, { cluster: c.cluster, founderWallet: c.founderWallet || null, program: chain.PROGRAMS[c.cluster], platformId: c.platformId || null, pump: c.pump, rows: sessions.concat(launches) });
}

// Owner only: list a coin that is already on the chain, for when the automatic listing did not go through.
async function adminAttach(req, res) {
  if (!guardAdmin(req, res)) return;
  const b = await jsonBody(req, res, 2000); if (!b) return;
  const c = cfg(), d = loadBook(c);
  const mint = text(b.mint, 60), sig = text(b.signature, 120);
  if (!B58_RE.test(mint) || b58decode(mint).length !== 32) return send(res, 400, { error: 'That is not a valid coin address.' });
  if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(sig)) return send(res, 400, { error: 'That is not a valid transaction signature.' });
  if (Object.values(d.launched).some((l) => l.mint === mint)) return send(res, 409, { error: 'That coin is already listed.' });
  const vr = await verifyLaunch(c, sig, mint);
  if (vr.error) return send(res, 422, { error: vr.error });
  const name = text(b.name, 32), symbol = text(b.symbol, 10);
  if (!name || !/^[A-Za-z0-9$._-]{1,10}$/.test(symbol)) return send(res, 400, { error: 'Add the coin name and ticker.' });
  d.launched[nextId(d)] = { venue: vr.venue, shareBps: vr.venue === 'pump' && c.pump && hasShare(vr, c.pump) ? c.pump.bps : 0, mint, signature: sig, wallet: vr.wallet, name, symbol, uri: '', img: '', at: Date.now(), founder: !!c.founderWallet && vr.wallet === c.founderWallet };
  saveBook(c, d);
  send(res, 200, { ok: true });
}

// Owner only: take a coin off the list (for example after a devnet test), or clear a session.
async function adminRelease(req, res) {
  if (!guardAdmin(req, res)) return;
  const b = await jsonBody(req, res, 500); if (!b) return;
  const c = cfg(), d = loadBook(c), id = text(String(b.id == null ? '' : b.id), 40);
  if (!id || (!d.launched[id] && !d.holds[id])) return send(res, 404, { error: 'No such entry.' });
  delete d.launched[id]; delete d.holds[id]; saveBook(c, d);
  send(res, 200, { ok: true });
}

// ---- Coin metadata hosting and the mainnet RPC proxy ----
const META_DIR = path.join(DATA_DIR, 'meta');
const IMG_DIR = path.join(DATA_DIR, 'images');
fs.mkdirSync(META_DIR, { recursive: true }); fs.mkdirSync(IMG_DIR, { recursive: true });
const LAUNCH_JS = path.join(__dirname, 'dist', 'launch.js');
const CORS = { 'Access-Control-Allow-Origin': '*' };
const IMG_MIME = { png: 'image/png' };
const RPC_METHODS = new Set(['getLatestBlockhash', 'getBlockHeight', 'getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getSlot',
  'simulateTransaction', 'sendTransaction', 'getSignatureStatuses', 'getTransaction', 'getGenesisHash', 'getFeeForMessage',
  'getMinimumBalanceForRentExemption', 'getRecentPrioritizationFees', 'getTokenAccountBalance', 'getTokenAccountsByOwner', 'getEpochInfo', 'getVersion']);

function adminOk(req) {
  const token = String(process.env.ADMIN_TOKEN || '').trim();
  if (!token) return false;
  const h = String(req.headers.authorization || '');
  const given = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}
function guardAdmin(req, res) {
  if (!String(process.env.ADMIN_TOKEN || '').trim()) { send(res, 503, { error: 'Launch tools are off. Set ADMIN_TOKEN on the server.' }); return false; }
  if (limited('adminfail:' + clientIp(req), 20, true)) { send(res, 429, { error: 'Too many wrong tries. Wait an hour.' }); return false; }
  if (!adminOk(req)) { limited('adminfail:' + clientIp(req), 20); send(res, 401, { error: 'Wrong token.' }); return false; }
  return true;
}
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
function cleanTwitter(v) {
  const t = text(v, 120);
  if (!t) return '';
  const host = '^(?:https?:\\/\\/)?(?:www\\.|mobile\\.)?(?:x|twitter)\\.com\\/';
  let m = new RegExp(host + '@?([A-Za-z0-9_]{1,15})\\/?(?:[?#].*)?$', 'i').exec(t);
  if (m) return 'https://x.com/' + m[1];
  m = new RegExp(host + '([A-Za-z0-9_]{1,15})\\/status\\/(\\d{1,25})\\/?(?:[?#].*)?$', 'i').exec(t);
  if (m) return 'https://x.com/' + m[1] + '/status/' + m[2];
  m = new RegExp(host + 'i\\/communities\\/(\\d{1,25})\\/?(?:[?#].*)?$', 'i').exec(t);
  if (m) return 'https://x.com/i/communities/' + m[1];
  return /^@?[A-Za-z0-9_]{1,15}$/.test(t) ? 'https://x.com/' + t.replace(/^@/, '') : null;
}
function cleanWebsite(v) {
  const t = text(v, 120);
  if (!t) return '';
  let u;
  try { u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.') || /\s/.test(t)) return null;
  return u.href.length <= 150 ? u.href : null;
}
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  return proto + '://' + req.headers.host;
}
// Forwards one JSON-RPC call to the private RPC of the network in use, so its address never reaches the browser.
async function rpcProxy(req, res, cluster) {
  const c = cfg();
  const target = c.cluster !== cluster ? '' : cluster === 'devnet' ? devnetRpc() : /^https?:\/\//.test(c.rpc) ? c.rpc : '';
  if (!target) return send(res, 404, { error: 'No private RPC is set up here for ' + cluster + '.' });
  if (limited('rpc:' + clientIp(req), 6000)) return send(res, 429, { error: 'Too many requests. Try again later.' });
  let body;
  try { body = JSON.parse(await readBody(req, 200 * 1024)); }
  catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Body must be JSON.' }); }
  if (!body || Array.isArray(body) || typeof body !== 'object' || !RPC_METHODS.has(body.method)) return send(res, 400, { error: 'That call is not allowed.' });
  try {
    const r = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id == null ? 1 : body.id, method: body.method, params: Array.isArray(body.params) ? body.params : [] }), signal: AbortSignal.timeout(20000) });
    const out = await r.text();
    res.writeHead(r.status === 429 ? 429 : 200, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.end(out);
  } catch (e) { send(res, 502, { error: 'The RPC did not answer.' }); }
}

function serveStatic(res, file, type, extra) {
  let data;
  try { data = fs.readFileSync(file); } catch (e) { return send(res, 404, 'Not found'); }
  res.writeHead(200, Object.assign({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300' }, extra || {}));
  res.end(data);
}


const MIME = { '.html': 'text/html; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  try {
    const uu = new URL(req.url, 'http://x'); const p = uu.pathname;
    if (req.method === 'POST' && p === '/api/ai/ideas') return await aiIdeas(req, res);
    if (req.method === 'POST' && p === '/api/ai/logo') return await aiLogo(req, res);
    if (req.method === 'POST' && p === '/api/challenge') return await challenge(req, res);
    if (req.method === 'POST' && p === '/api/reserve') return await reserve(req, res);
    if (req.method === 'POST' && p === '/api/metadata') return await createMetadata(req, res);
    if (req.method === 'POST' && p === '/api/launched') return await launched(req, res);
    if (req.method === 'POST' && p === '/api/release') return await releaseHold(req, res);
    if (req.method === 'POST' && p === '/api/admin/release') return await adminRelease(req, res);
    if (req.method === 'POST' && p === '/api/admin/state') return await adminState(req, res);
    if (req.method === 'POST' && p === '/api/admin/attach') return await adminAttach(req, res);
    { const m = /^\/api\/rpc\/(mainnet|devnet)$/.exec(p); if (m && req.method === 'POST') return await rpcProxy(req, res, m[1]); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    if (p === '/api/state') return stateApi(res, uu.searchParams.get('wallet'));
    if (p === '/api/prices') return await pricesApi(res);
    { const m = /^\/api\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(p); if (m) return await coinInfo(res, m[1]); }
    if (/^\/coin\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p)) { res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' }); return res.end(fs.readFileSync(COIN_PAGE)); }
    if (p === '/admin') { res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' }); return res.end(fs.readFileSync(path.join(__dirname, 'admin.html'))); }
    if (p === '/tabtest') { res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' }); return res.end(fs.readFileSync(path.join(__dirname, 'tabtest.html'))); } // temporary
    if (p === '/api/health') return send(res, 200, { ok: true });
    if (p === '/fonts/souvenir-bold.woff2') return serveStatic(res, path.join(__dirname, 'fonts', 'souvenir-bold.woff2'), 'font/woff2');
    if (p === '/style.css') return serveStatic(res, path.join(__dirname, 'style.css'), 'text/css; charset=utf-8', { 'Cache-Control': 'no-cache' });
    if (p === '/theme.js') return serveStatic(res, path.join(__dirname, 'theme.js'), 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    if (p === '/jump.js') return serveStatic(res, path.join(__dirname, 'jump.js'), 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    if (p === '/app.js') return serveStatic(res, path.join(__dirname, 'app.js'), 'application/javascript; charset=utf-8', { 'Cache-Control': 'no-cache' });
    if (p === '/launch.js') {
      if (!fs.existsSync(LAUNCH_JS)) return send(res, 404, 'Not built yet. Run npm run build.');
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return res.end(fs.readFileSync(LAUNCH_JS));
    }
    let mm = /^\/metadata\/([a-f0-9]{16})\.json$/.exec(p);
    if (mm) return serveStatic(res, path.join(META_DIR, mm[1] + '.json'), 'application/json; charset=utf-8', CORS);
    mm = /^\/images\/([a-f0-9]{16})\.(png)$/.exec(p);
    if (mm) return serveStatic(res, path.join(IMG_DIR, mm[1] + '.' + mm[2]), IMG_MIME[mm[2]], CORS);
    if (p === '/' || p === '/index.html') {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
      return res.end(fs.readFileSync(INDEX));
    }
    if (p === '/share-card.png') return serveStatic(res, path.join(__dirname, 'share-card.png'), 'image/png');
    if (p === '/favicon.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' }); return res.end(FAVICON); }
    if (p === '/favicon.ico' || p === '/apple-touch-icon.png') return send(res, 200, art.brandPng(p === '/favicon.ico' ? 64 : 180), { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
    return send(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Server error.' });
  }
});

if (require.main === module) server.listen(PORT, '0.0.0.0', () => console.log('Vert Pad listening on ' + PORT + ', data in ' + DATA_DIR));
module.exports = server;
