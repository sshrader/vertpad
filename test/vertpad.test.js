'use strict';
// Server tests against a fake chain. No packages needed.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let failed = 0;
function check(label, ok, extra) { console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : ' ' + (extra || ''))); if (!ok) failed++; }

(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vertpad-'));
  process.env.LAUNCH_RETRY_MS = '5';
  process.env.ADMIN_TOKEN = 'a'.repeat(32);
  const chain = require('../chain.js');
  const wallet = () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return { address: chain.b58encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)), sign: (m) => crypto.sign(null, Buffer.from(m), privateKey).toString('base64') };
  };
  const txs = {};
  const rpc = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => { const j = JSON.parse(b); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: j.method === 'getTransaction' ? txs[j.params[0]] || null : null })); });
  });
  await new Promise((ok) => rpc.listen(0, '127.0.0.1', ok));
  process.env.DEVNET_RPC_URL = 'http://127.0.0.1:' + rpc.address().port;

  const server = require('../server.js');
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (p, body, tok) => { const r = await fetch(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, tok ? { Authorization: 'Bearer ' + tok } : {}), body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  const state = async () => (await fetch(base + '/api/state')).json();

  const st = await state();
  check('starts on devnet with one coin per launch', st.cluster === 'devnet' && st.maxBatch === 1);
  check('the page is told to use the private devnet RPC, but not its address', st.devnetProxy === true && !JSON.stringify(st).includes(String(rpc.address().port)));
  const via = await post('/api/rpc/devnet', { jsonrpc: '2.0', id: 7, method: 'getBalance', params: ['x'] });
  check('devnet calls are forwarded', via.status === 200 && 'result' in via.json, JSON.stringify(via.json));
  check('a method that is not listed is refused', (await post('/api/rpc/devnet', { method: 'getProgramAccounts' })).status === 400);
  check('the mainnet proxy is closed on devnet', (await post('/api/rpc/mainnet', { method: 'getBalance' })).status === 404);
  check('uses the devnet LaunchLab program', st.program === chain.PROGRAMS.devnet);

  const me = wallet();
  const ch = (await post('/api/challenge', { wallet: me.address })).json;
  const rs = await post('/api/reserve', { wallet: me.address, nonce: ch.nonce, signature: me.sign(ch.message) });
  check('signed wallet gets a session', rs.status === 200 && !!rs.json.token);
  const token = rs.json.token;

  const png = Buffer.alloc(200); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.writeUInt32BE(128, 16); png.writeUInt32BE(128, 20);
  const logo = 'data:image/png;base64,' + png.toString('base64');
  const meta = (symbol) => post('/api/metadata', { logo, name: 'Coin ' + symbol, symbol }, token);
  const a = await meta('AAA');
  check('first coin saved', a.status === 201 && !!a.json.id);
  check('a second coin in the same launch is refused', (await meta('BBB')).status === 409);
  check('the same ticker twice is refused', (await meta('aaa')).status === 409);

  // A launch transaction as the chain would report it.
  const fakeTx = (mint, uri, opts = {}) => {
    const program = chain.PROGRAMS.devnet;
    const keys = [opts.payer || me.address, mint, program, chain.poolFor(mint, program), opts.platform || st.platformId];
    return { meta: { err: opts.err || null }, transaction: { message: { header: { numRequiredSignatures: 2 }, accountKeys: keys, instructions: [{ programIdIndex: 2, data: chain.b58encode(Buffer.concat([Buffer.from([1, 2, 3]), Buffer.from(uri)])) }] } } };
  };
  const sigOf = () => chain.b58encode(crypto.randomBytes(64));
  const launch = async (coin, opts, uri, tok) => { const mint = wallet().address, signature = sigOf(); txs[signature] = fakeTx(mint, uri || coin.json.uri, opts); return { mint, res: await post('/api/launched', { id: coin.json.id, mint, signature }, tok || token) }; };

  check('another platform is refused', (await launch(a, { platform: wallet().address })).res.status === 422);
  check('someone else\'s transaction is refused', (await launch(a, { payer: wallet().address })).res.status === 422);
  check('a failed transaction is refused', (await launch(a, { err: { x: 1 } })).res.status === 422);
  check('different metadata is refused', (await launch(a, {}, 'https://elsewhere.example/metadata/other.json')).res.status === 422);
  const la = await launch(a);
  check('a real launch is listed', la.res.status === 200, JSON.stringify(la.res.json));
  { const t = await launch(a); check('the same coin cannot be listed twice', t.res.status === 400 || t.res.status === 401, JSON.stringify(t.res.json)); }
  check('session ends when the launch is done', (await meta('EEE')).status === 401);
  // The next coin is a new session.
  const again = async (symbol) => {
    const ch2 = (await post('/api/challenge', { wallet: me.address })).json;
    const rs2 = await post('/api/reserve', { wallet: me.address, nonce: ch2.nonce, signature: me.sign(ch2.message) });
    const md = await post('/api/metadata', { logo, name: 'Coin ' + symbol, symbol }, rs2.json.token);
    return { rs2, md, tok: rs2.json.token };
  };
  const b = await again('BBB');
  check('a second launch starts a new session', b.rs2.status === 200 && b.md.status === 201, JSON.stringify([b.rs2.json, b.md.json]));
  { const l = await launch(b.md, undefined, undefined, b.tok); check('the second coin lists', l.res.status === 200, JSON.stringify(l.res.json)); }
  const c = await again('CCC');
  check('the third coin lists', c.md.status === 201 && (await launch(c.md, undefined, undefined, c.tok)).res.status === 200);
  const after = await state();
  check('three launches are on the list', after.count === 3);

  for (const p of ['/', '/coin/' + la.mint, '/admin', '/app.js', '/style.css', '/favicon.svg', '/favicon.ico']) check('serves ' + p, (await fetch(base + p)).status === 200);
  const info = await (await fetch(base + '/api/coin/' + la.mint)).json();
  check('coin page data answers without chain data', info.symbol === 'AAA' && Array.isArray(info.notes));

  // pump.fun: off until a platform wallet is set, and a launch is only listed with Vert Pad's fee share in it.
  check('pump.fun is off without a platform wallet', st.pump === null);
  const platform = wallet(), dev = wallet();
  process.env.PLATFORM_WALLET = platform.address;
  check('the share defaults to 1% of creator fees', (await state()).pump.bps === 100);
  const ch2 = (await post('/api/challenge', { wallet: dev.address })).json;
  const token2 = (await post('/api/reserve', { wallet: dev.address, nonce: ch2.nonce, signature: dev.sign(ch2.message) })).json.token;
  const p1 = await post('/api/metadata', { logo, name: 'Pumped', symbol: 'PMP' }, token2);
  const pumpTx = (mint, shares) => {
    const keys = [dev.address, mint, chain.PUMP, chain.curveFor(mint), chain.PUMP_FEES];
    const create = Buffer.concat([Buffer.from([214, 144, 76, 236, 95, 139, 49, 180]), Buffer.from(p1.json.uri)]);
    const ixs = [{ programIdIndex: 2, data: chain.b58encode(create) }];
    if (shares) {
      const parts = shares.map(([who, bps]) => { const x = Buffer.alloc(34); chain.b58decode(who).copy(x); x.writeUInt16LE(bps, 32); return x; });
      ixs.push({ programIdIndex: 4, data: chain.b58encode(Buffer.concat([Buffer.from([111, 251, 49, 6, 78, 78, 106, 18]), Buffer.from([shares.length, 0, 0, 0]), ...parts])) });
    }
    return { meta: { err: null }, transaction: { message: { header: { numRequiredSignatures: 2 }, accountKeys: keys, instructions: ixs } } };
  };
  const pumpLaunch = async (shares) => { const mint = wallet().address, signature = sigOf(); txs[signature] = pumpTx(mint, shares); return { mint, res: await post('/api/launched', { id: p1.json.id, mint, signature }, token2) }; };
  check('a pump.fun launch without the share is refused', (await pumpLaunch(null)).res.status === 422);
  check('a smaller share is refused', (await pumpLaunch([[dev.address, 9999], [platform.address, 1]])).res.status === 422);
  check('a share to another wallet is refused', (await pumpLaunch([[dev.address, 9900], [wallet().address, 100]])).res.status === 422);
  const pl = await pumpLaunch([[dev.address, 9900], [platform.address, 100]]);
  check('a pump.fun launch with the share is listed', pl.res.status === 200, JSON.stringify(pl.res.json));
  const pinfo = await (await fetch(base + '/api/coin/' + pl.mint)).json();
  check('its coin page knows the launchpad and share', pinfo.venue === 'pump' && pinfo.shareBps === 100);
  const mine = (await (await fetch(base + '/api/state?wallet=' + dev.address)).json()).mine;
  check('the dev sees it among their coins', mine.length === 1 && mine[0].venue === 'pump' && mine[0].shareBps === 100);
  delete process.env.PLATFORM_WALLET;

  // A pump.fun curve reads into the same shape as a LaunchLab pool.
  const curve = Buffer.alloc(120);
  [[8, 1073000000000000n], [16, 30000000000n], [24, 793100000000000n], [32, 0n], [40, 1000000000000000n]].forEach(([o, v]) => curve.writeBigUInt64LE(v, o));
  const cp = chain.curvePool(wallet().address, chain.readCurve(curve.toString('base64')));
  check('a fresh pump curve fills at about 85 SOL', cp.progress === 0 && Math.round(cp.targetSol) === 85, JSON.stringify(cp));

  // Pool decoding follows the LaunchLab layout.
  const pool = Buffer.alloc(429); pool[17] = 0; pool[18] = 6; pool[19] = 9; pool.writeBigUInt64LE(85000000000n, 69); pool.writeBigUInt64LE(8500000000n, 61);
  const p = chain.readPool(pool.toString('base64'));
  check('pool fields are read', p.target === 85000000000n && p.realB === 8500000000n && p.decimals === 6);

  // AI ideas, against a fake AI service.
  check('AI is off without a key', st.ai === false && (await post('/api/ai/ideas', { idea: 'moon cabbages' })).status === 503);
  const asked = [];
  const fakeAi = http.createServer((req, res) => {
    let d = ''; req.on('data', (x) => (d += x));
    req.on('end', () => {
      asked.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(d) });
      const coins = [{ name: 'Cabbage Bot', ticker: '$cbot!', description: 'A sleepy robot.', logo: 'a robot' }, { name: 'Copy', ticker: 'CBOT', description: 'same ticker', logo: 'x' }, { name: 'Moon Leaf', ticker: 'LEAF', description: 'Leaves.', logo: 'a leaf' }];
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/chat/completions' ? { choices: [{ message: { content: JSON.stringify({ coins }) } }] } : { data: [{ b64_json: png.toString('base64') }] }));
    });
  });
  await new Promise((ok) => fakeAi.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'http://127.0.0.1:' + fakeAi.address().port, AI_DAILY_LOGOS: '1' });
  const ideas = await post('/api/ai/ideas', { idea: 'moon cabbages' });
  check('ideas come back with clean, distinct tickers', ideas.status === 200 && ideas.json.coins.map((x) => x.symbol).join() === 'CBOT,LEAF', JSON.stringify(ideas.json));
  check('the key goes only to the AI service', asked[0].auth === 'Bearer test-key' && !JSON.stringify(await state()).includes('test-key'));
  const art = await post('/api/ai/logo', { name: 'Cabbage Bot', brief: 'a robot' });
  check('a logo comes back as a PNG', art.status === 200 && art.json.image.startsWith('data:image/png;base64,'));
  check('the daily logo cap holds', (await post('/api/ai/logo', { name: 'Cabbage Bot', brief: 'a robot' })).status === 429 && asked.length === 2);
  check('non-JSON posts are refused', (await fetch(base + '/api/ai/ideas', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"idea":"cabbages"}' })).status === 415);
  fakeAi.close();

  // Cloudflare takes over when its two settings are present.
  const cfAsked = [];
  let exhausted = false;
  const fakeCf = http.createServer((req, res) => {
    let d = ''; req.on('data', (x) => (d += x));
    req.on('end', () => {
      cfAsked.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(d) });
      res.setHeader('Content-Type', 'application/json');
      const body = cfAsked[cfAsked.length - 1].body;
      if (body.response_format && /strict/.test(body.messages[1].content)) { res.statusCode = 400; return res.end(JSON.stringify({ success: false, errors: [{ code: 5025, message: "JSON Mode couldn't be met" }] })); }
      if (body.messages && /strict/.test(body.messages[1].content)) return res.end(JSON.stringify({ success: true, result: { response: 'Sure:\n```json\n{"coins":[{"name":"Plain","ticker":"PLN","description":"x","logo":"y"}]}\n```' } }));
      if (body.messages && /hollow/.test(body.messages[1].content)) return res.end(JSON.stringify({ success: true, result: { response: body.response_format ? { coins: [] } : '[{"Name":"Grape Escape","Symbol":"GRPE","description":"Fruit for apes."}]' } }));
      if (exhausted) { res.statusCode = 429; return res.end(JSON.stringify({ success: false, errors: [{ message: 'daily free allocation used' }] })); }
      const result = req.url.includes('flux') ? { image: '/9j/' + 'A'.repeat(40) } : { response: { coins: [{ name: 'Leaf Two', ticker: 'LEAF2', description: 'More leaves.', logo: 'a leaf' }] } };
      res.end(JSON.stringify({ success: true, result }));
    });
  });
  await new Promise((ok) => fakeCf.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: 'acct123', CLOUDFLARE_API_TOKEN: 'cf-token', CLOUDFLARE_BASE_URL: 'http://127.0.0.1:' + fakeCf.address().port, AI_DAILY_LOGOS: '10' });
  const cfIdeas = await post('/api/ai/ideas', { idea: 'moon cabbages' });
  check('Cloudflare ideas are read', cfIdeas.status === 200 && cfIdeas.json.coins[0].symbol === 'LEAF2', JSON.stringify(cfIdeas.json));
  check('Cloudflare gets the account and token', cfAsked[0].url.startsWith('/accounts/acct123/ai/run/@cf/meta/') && cfAsked[0].auth === 'Bearer cf-token');
  const cfArt = await post('/api/ai/logo', { name: 'Leaf Two', brief: 'a leaf' });
  check('a Cloudflare logo comes back as a JPEG', cfArt.status === 200 && cfArt.json.image.startsWith('data:image/jpeg;base64,'), JSON.stringify(cfArt.json));
  process.env.CLOUDFLARE_ACCOUNT_ID = 'a'.repeat(32);
  const retried = await post('/api/ai/ideas', { idea: 'strict cabbages' });
  check('a refused JSON mode is retried in plain text', retried.status === 200 && retried.json.coins[0].symbol === 'PLN', JSON.stringify(retried.json));
  const empty = await post('/api/ai/ideas', { idea: 'hollow cabbages' });
  check('an empty JSON mode answer is retried', empty.status === 200 && empty.json.coins[0].symbol === 'GRPE', JSON.stringify(empty.json));
  const kept = await post('/api/ai/ideas', { keepName: true, idea: 'My Own Name', about: 'cabbages' });
  check('a typed name is kept', kept.status === 200 && kept.json.coins.every((c) => c.name === 'My Own Name') && kept.json.coins.length === 3 && kept.json.coins.every((c) => c.symbol.startsWith('M') || c.symbol.startsWith('O') || c.symbol.startsWith('N')), JSON.stringify(kept.json));
  check('the model is told the name', cfAsked[cfAsked.length - 1].body.messages[1].content === 'Coin name: My Own Name\nAbout the coin: cabbages');
  const spam = await post('/api/ai/ideas', { keepName: true, idea: 'Spammer' });
  check('tickers come from the typed name', spam.status === 200 && spam.json.coins.map((c) => c.symbol).join() === 'SPAMMER,SPMMR,SPAM', JSON.stringify(spam.json));
  exhausted = true;
  check('a used-up allowance is reported', (await post('/api/ai/logo', { name: 'Leaf Two', brief: 'a leaf' })).status === 429);
  fakeCf.close();

  server.close(); rpc.close();
  console.log(failed ? failed + ' FAILED' : 'All tests passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
