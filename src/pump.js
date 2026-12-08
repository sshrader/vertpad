// pump.fun launches. Each coin is created with your first buy in one transaction, and carries the creator fee split that
// gives Vert Pad its share: in the same transaction when it fits, otherwise in a second one approved at the same time.
// Both need a lookup table, set up once per wallet.
import { AddressLookupTableProgram, ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionMessage, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PUMP_SDK, OnlinePumpSdk, getBuyTokenAmountFromSolAmount, feeSharingConfigPda, creatorVaultPda } from '@pump-fun/pump-sdk';
import BN from 'bn.js';
import { inspectPump } from './guard-pump.js';
import { signInTime, explorerTx, message, open, phase, sendAndPoll, signAndSend, wait } from './common.js';

const MAX_TX_BYTES = 1232;
const COST_PER_COIN = 0.04; // rough rent and network fees for one launch with its fee split, in SOL
const LUT_CHUNK = 18;
const RENT_FLOOR = 890880; // lamports an empty fee vault keeps

// Who gets the creator fees. The platform wallet's own launches need no split.
export function shareholdersFor(user, platform) {
  if (!platform || !platform.wallet || !platform.bps || platform.wallet === user) return null;
  return [{ address: user, shareBps: 10000 - platform.bps }, { address: platform.wallet, shareBps: platform.bps }];
}

export async function instructionsFor({ global, feeConfig, userKey, mint, coin, lamports, shareholders }) {
  const base = { global, mint, name: coin.name, symbol: coin.symbol, uri: coin.uri, creator: userKey, user: userKey, mayhemMode: false };
  const buy = lamports.gtn(0);
  let ixs;
  if (buy) {
    // A brand new coin has no curve yet, so the first buy is priced against a fresh one.
    const amount = getBuyTokenAmountFromSolAmount({ global, feeConfig, mintSupply: null, bondingCurve: null, amount: lamports, quoteMint: NATIVE_MINT });
    if (amount.lten(0)) throw new Error('That first buy returns no tokens. Try a larger amount.');
    ixs = await PUMP_SDK.createV2AndBuyV2Instructions(Object.assign({ amount, quoteAmount: lamports, slippage: 1 }, base));
  } else ixs = [await PUMP_SDK.createV2Instruction(base)];
  if (shareholders) {
    // Fees from the first buy are moved to your own vault first; the program will not change the creator while they sit on the curve.
    if (buy) ixs.push(await PUMP_SDK.sweepCreatorFeeInstruction({ payer: userKey, mint, creator: userKey, quoteMint: NATIVE_MINT }));
    ixs.push(await PUMP_SDK.createFeeSharingConfig({ creator: userKey, mint, pool: null }));
    ixs.push(await PUMP_SDK.updateFeeSharesV2({
      authority: userKey, mint, currentShareholders: [userKey],
      newShareholders: shareholders.map((s) => ({ address: new PublicKey(s.address), shareBps: s.shareBps })),
      quoteMint: NATIVE_MINT, quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurveComplete: false
    }));
  }
  return ixs;
}

function keysOf(ixs) {
  const out = new Set();
  for (const ix of ixs) { out.add(ix.programId.toBase58()); for (const k of ix.keys) out.add(k.pubkey.toBase58()); }
  return out;
}

// Addresses that stay the same from one coin to the next, which is what the lookup table holds. Found by building for two
// throwaway coins. The program picks fee accounts at random, so try until the second coin picks the same ones as the first.
async function sharedAddresses(args) {
  const sample = () => instructionsFor(Object.assign({}, args, { mint: Keypair.generate().publicKey, lamports: new BN(1000000), coin: { name: 'x', symbol: 'x', uri: 'x' } }));
  const first = keysOf(await sample());
  let best = [];
  for (let i = 0; i < 120; i++) {
    const other = keysOf(await sample());
    const both = [...first].filter((k) => other.has(k) && k !== args.userKey.toBase58());
    if (both.length > best.length) best = both;
  }
  return best;
}

const tableKeyName = (cfg, userKey) => 'vertpad-lut:' + cfg.label + ':' + userKey.toBase58();
const savedTable = (cfg, userKey) => { try { return localStorage.getItem(tableKeyName(cfg, userKey)); } catch (e) { return null; } };
const saveTable = (cfg, userKey, addr) => { try { localStorage.setItem(tableKeyName(cfg, userKey), addr); } catch (e) { /* only a convenience */ } };

// Finds or builds this wallet's lookup table. Building it takes a wallet approval or two, the first time only.
async function lookupTable({ step, cfg, conn, wallet, userKey, args }) {
  let table = null;
  const saved = savedTable(cfg, userKey);
  if (saved) {
    try { table = (await conn.getAddressLookupTable(new PublicKey(saved))).value; } catch (e) { table = null; }
    // Only a table this wallet controls is trusted, so an altered saved value cannot swap in someone else's.
    if (table && !(table.state.authority && table.state.authority.equals(userKey))) table = null;
  }
  const keys = await sharedAddresses(args);
  const have = new Set(table ? table.state.addresses.map((x) => x.toBase58()) : []);
  const missing = keys.filter((k) => !have.has(k));
  // A saved table made for other random fee accounts is still good: launches are rebuilt until they pick ones it holds.
  if (table && missing.length <= 4) { step('Lookup table')('ok', 'Using your saved table'); return table; }

  let tableKey = table ? table.key : null;
  for (let i = 0; i < missing.length; i += LUT_CHUNK) {
    const n = ' ' + (i / LUT_CHUNK + 1) + ' of ' + Math.ceil(missing.length / LUT_CHUNK);
    for (let attempt = 0; ; attempt++) {
      const tx = new Transaction(), creating = !tableKey || (!table && i === 0);
      if (creating) {
        // A node a little behind can refuse the newest slot, so use a finalized one and go older on a retry.
        const slot = Math.max(0, (await conn.getSlot('finalized')) - attempt * 24);
        const [ix, addr] = AddressLookupTableProgram.createLookupTable({ authority: userKey, payer: userKey, recentSlot: slot });
        tx.add(ix); tableKey = addr;
      }
      tx.add(AddressLookupTableProgram.extendLookupTable({ payer: userKey, authority: userKey, lookupTable: tableKey, addresses: missing.slice(i, i + LUT_CHUNK).map((k) => new PublicKey(k)) }));
      try { await signAndSend(step, conn, cfg, wallet, userKey, tx, 'lookup table (one time)' + n); break; }
      catch (e) { if (!creating || attempt >= 3 || !/not a recent slot|invalid instruction data/i.test(message(e))) throw e; await wait(1000); }
    }
    saveTable(cfg, userKey, tableKey.toBase58()); // remembered early, so a declined second step is picked up next time
  }
  for (let i = 0; i < 20; i++) {
    const t = (await conn.getAddressLookupTable(tableKey)).value;
    if (t && missing.every((k) => t.state.addresses.some((x) => x.toBase58() === k))) { await wait(2500); return t; }
    await wait(1000);
  }
  throw new Error('The lookup table was created but is not readable yet. Press Launch again in a few seconds.');
}

// Builds one coin's transaction, rebuilding until its randomly picked fee accounts are ones the table holds.
async function buildTx({ args, mint, table, priority, blockhash, part }) {
  const pre = [ComputeBudgetProgram.setComputeUnitLimit({ units: 600000 })];
  if (priority) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority }));
  let smallest = Infinity;
  for (let i = 0; i < 150; i++) {
    const all = await instructionsFor(Object.assign({ mint: mint.publicKey }, args));
    // The split is the last steps: fee sweep (only after a first buy), sharing setup, shares.
    const cut = all.length - (args.shareholders ? (args.lamports.gtn(0) ? 3 : 2) : 0);
    const instructions = pre.concat(part === 'launch' ? all.slice(0, cut) : part === 'split' ? all.slice(cut) : all);
    let size;
    try {
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: args.userKey, recentBlockhash: blockhash, instructions }).compileToV0Message([table]));
      size = tx.serialize().length;
      if (size <= MAX_TX_BYTES) return { tx, size };
    } catch (e) { if (!/overrun|too large|range/i.test(message(e))) throw e; size = Infinity; }
    smallest = Math.min(smallest, size);
  }
  return { tx: null, size: smallest };
}

// One transaction if everything fits, otherwise the launch and the split as two. Each one is checked before signing.
async function buildCoin({ args, mint, table, priority, blockhash }) {
  const check = (tx, part) => inspectPump(tx.message, tx.message.getAccountKeys({ addressLookupTableAccounts: [table] }), {
    user: args.userKey, mint: mint.publicKey, name: args.coin.name, symbol: args.coin.symbol, uri: args.coin.uri, lamports: args.lamports, shareholders: args.shareholders, part
  });
  for (const parts of args.shareholders ? [['all'], ['launch', 'split']] : [['all']]) {
    const out = [];
    for (const part of parts) {
      const b = await buildTx({ args, mint, table, priority, blockhash, part });
      if (!b.tx) { out.length = 0; break; }
      check(b.tx, part); out.push(b);
    }
    if (out.length) return out;
  }
  throw new Error('This launch is too large for one transaction. Try a shorter name.');
}

// Adds the fee split to a coin whose second transaction did not go through.
export async function addPumpSplit({ cluster, wallet, user, platform, mint }, step) {
  const { cfg, conn } = await open(cluster);
  const userKey = new PublicKey(user), mintKey = new PublicKey(mint), shareholders = shareholdersFor(user, platform);
  const global = await new OnlinePumpSdk(conn).fetchGlobal();
  // Built as for a coin with a first buy, so any fee still on the curve is swept first. A throwaway amount; no buy is sent.
  const all = await instructionsFor({ global, feeConfig: null, userKey, mint: mintKey, coin: { name: 'x', symbol: 'x', uri: 'x' }, lamports: new BN(1000000), shareholders });
  const tx = new Transaction().add(...all.slice(-3));
  if (cfg.priority) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priority }));
  return signAndSend(step, conn, cfg, wallet, userKey, tx, 'fee split');
}

// Same result shape as the LaunchLab batch.
export async function launchPumpBatch({ cluster, wallet, user, platform, coins }, step) {
  const userKey = new PublicKey(user);
  const shareholders = shareholdersFor(user, platform);
  const ctx = await phase(step, 'Network and wallet check', async (done) => {
    const { cfg, conn } = await open(cluster);
    const online = new OnlinePumpSdk(conn);
    const [global, bal] = await Promise.all([online.fetchGlobal(), conn.getBalance(userKey)]);
    let feeConfig = null; try { feeConfig = await online.fetchFeeConfig(); } catch (e) { /* the quote also works without it */ }
    const need = coins.reduce((s, c) => s + c.buySol * 1.03 + COST_PER_COIN, 0);
    if (bal / LAMPORTS_PER_SOL < need) throw new Error('This wallet has ' + (bal / LAMPORTS_PER_SOL).toFixed(3) + ' SOL and the batch needs about ' + need.toFixed(3) + ' SOL.');
    if (typeof wallet.signAllTransactions !== 'function') throw new Error('This wallet cannot approve several transactions at once.');
    done('ok', cfg.label + ', ' + (bal / LAMPORTS_PER_SOL).toFixed(3) + ' SOL available');
    return { cfg, conn, global, feeConfig };
  });
  const { cfg, conn, global, feeConfig } = ctx;
  const common = { global, feeConfig, userKey, shareholders };
  const table = await lookupTable({ step, cfg, conn, wallet, userKey, args: common });

  const built = [];
  for (const coin of coins) {
    await phase(step, 'Build $' + coin.symbol, async (done) => {
      const mint = Keypair.generate(), lamports = new BN(Math.round(coin.buySol * LAMPORTS_PER_SOL));
      const args = Object.assign({ coin, lamports }, common);
      const parts = await buildCoin({ args, mint, table, priority: cfg.priority, blockhash: (await conn.getLatestBlockhash('confirmed')).blockhash });
      built.push({ coin, mint, txs: parts.map((p) => p.tx) });
      done('ok', (parts.length === 1 ? 'one transaction' : 'two transactions (the fee split follows the launch)') + ', checked');
    });
  }

  await phase(step, 'Dry run', async (done) => {
    for (const b of built) {
      let sim = null;
      for (let i = 0; i < 6; i++) { // a new lookup table can take a moment before it can be used
        // A separate split can only be tried once the coin exists, so the launch itself is tried here.
        sim = await conn.simulateTransaction(b.txs[0], { sigVerify: false, replaceRecentBlockhash: true });
        if (!sim.value.err) break;
        await wait(1500);
      }
      if (sim.value.err) throw new Error('$' + b.coin.symbol + ' was rejected: ' + JSON.stringify(sim.value.err) + '. ' + (sim.value.logs || []).slice(-4).join(' | '));
    }
    done('ok', 'The network accepts every launch');
  });

  let latest;
  await phase(step, 'Approve in your wallet', async (done) => {
    const all = built.flatMap((b) => b.txs);
    const approved = await signInTime(conn, (blockhash) => {
      for (const t of all) { t.message.recentBlockhash = blockhash; t.signatures = t.signatures.map(() => new Uint8Array(64)); }
      return wallet.signAllTransactions(all);
    }, (text) => done('run', text));
    latest = approved.latest;
    const signed = approved.signed;
    // The wallet signs first, then each new coin signs its own launch.
    let n = 0;
    for (const b of built) {
      b.txs = b.txs.map(() => signed[n++]);
      b.txs[0].sign([b.mint]);
    }
    done('ok', all.length + ' transaction' + (all.length === 1 ? '' : 's') + ' approved');
  });

  // Coins are sent side by side. A coin's split goes after its launch.
  return await Promise.all(built.map(async (b) => {
    const done = step('Launch $' + b.coin.symbol);
    const res = { id: b.coin.id, symbol: b.coin.symbol, mint: b.mint.publicKey.toBase58(), ok: false, signature: '', splitSignature: '', splitError: '', atomic: true, error: '', buyError: '' };
    try { res.signature = await sendAndPoll(conn, b.txs[0].serialize(), latest.lastValidBlockHeight); res.ok = true; }
    catch (e) { res.error = message(e); res.signature = e.signature || ''; res.unknown = !!e.signature && !e.failed; done('err', res.error, res.signature ? explorerTx(cfg, res.signature) : ''); return res; }
    if (b.txs[1]) {
      try { res.splitSignature = await sendAndPoll(conn, b.txs[1].serialize(), latest.lastValidBlockHeight); }
      catch (e) { res.splitError = message(e); }
    }
    done(res.splitError ? 'warn' : 'ok', res.splitError ? 'Created, but the fee split did not go through: ' + res.splitError : 'Created', explorerTx(cfg, res.signature));
    return res;
  }));
}

// ---------- pump.fun creator fees ----------
// A split coin collects its creator fees in the coin's own vault. "Pay out" sends every shareholder their part.

// SOL waiting for one split coin (before it is divided).
export async function pumpCoinFees(cluster, mint) {
  const { conn } = await open(cluster);
  const mintKey = new PublicKey(mint);
  const vault = await conn.getBalance(creatorVaultPda(feeSharingConfigPda(mintKey)));
  let onCurve = 0;
  const curve = await new OnlinePumpSdk(conn).fetchBondingCurve(mintKey);
  if (curve && curve.creatorFee) onCurve = Number(curve.creatorFee.toString());
  return (Math.max(0, vault - RENT_FLOOR) + onCurve) / LAMPORTS_PER_SOL;
}

export async function payOutPumpFees({ cluster, wallet, user, mint }, step) {
  const { cfg, conn } = await open(cluster);
  const userKey = new PublicKey(user);
  const out = await new OnlinePumpSdk(conn).buildDistributeCreatorFeesInstructions(new PublicKey(mint), { payer: userKey });
  const tx = new Transaction().add(...out.instructions);
  if (cfg.priority) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priority }));
  return signAndSend(step, conn, cfg, wallet, userKey, tx, 'payout');
}

// Fees that go straight to a wallet (coins without a split, and the fee on a launcher's own first buy).
export async function pumpCreatorFees(cluster, address) {
  const { conn } = await open(cluster);
  const bal = await new OnlinePumpSdk(conn).getCreatorVaultBalanceBothPrograms(new PublicKey(address));
  return Number(bal.toString()) / LAMPORTS_PER_SOL;
}

export async function claimPumpCreatorFees({ cluster, wallet, user }, step) {
  const { cfg, conn } = await open(cluster);
  const userKey = new PublicKey(user);
  const ixs = await new OnlinePumpSdk(conn).collectCoinCreatorFeeInstructions(userKey, userKey);
  const tx = new Transaction().add(...ixs);
  if (cfg.priority) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: cfg.priority }));
  return signAndSend(step, conn, cfg, wallet, userKey, tx, 'claim');
}
