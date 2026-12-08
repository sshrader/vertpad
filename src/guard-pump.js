// Checks every built pump.fun launch before the wallet is asked to approve it. It refuses anything beyond:
// create this one coin with your wallet as creator, spend at most the first buy (plus 1% slippage), and set
// exactly the creator fee split shown on the page.
import { ComputeBudgetProgram, PublicKey } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token';

export const PUMP_PROGRAM = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
export const PUMP_FEES_PROGRAM = new PublicKey('pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ');
export const IX = {
  createV2: [214, 144, 76, 236, 95, 139, 49, 180],
  buyV2: [184, 23, 238, 97, 103, 197, 211, 61],
  sweepCreatorFee: [32, 246, 191, 52, 8, 201, 73, 186],
  createFeeSharingConfig: [195, 78, 86, 76, 111, 52, 251, 213],
  updateFeeSharesV2: [111, 251, 49, 6, 78, 78, 106, 18],
};
const MAX_PRIORITY_LAMPORTS = 5000000n; // 0.005 SOL
const is = (data, disc) => disc.every((b, i) => data[i] === b);

function reader(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  const take = (n) => { if (at + n > data.length) throw new Error('Refusing to sign: an instruction is shorter than expected.'); const from = at; at += n; return from; };
  return {
    u8: () => data[take(1)], u16: () => view.getUint16(take(2), true), u32: () => view.getUint32(take(4), true), u64: () => view.getBigUint64(take(8), true),
    bytes: (n) => { const f = take(n); return data.subarray(f, f + n); },
    done: () => at === data.length,
  };
}
const utf8 = (r) => new TextDecoder().decode(r.bytes(r.u32()));

// want: { user, mint, name, symbol, uri, lamports, shareholders: [{ address, shareBps }] or null, part }
// part: 'all' (one transaction), or 'launch' and 'split' when the two do not fit together.
export function inspectPump(msg, keys, want) {
  const refuse = (why) => { throw new Error('Refusing to sign: ' + why); };
  const { user, mint } = want, lamports = BigInt(want.lamports.toString());
  const signers = msg.staticAccountKeys.slice(0, msg.header.numRequiredSignatures);
  if (!signers[0].equals(user)) refuse('your wallet is not the fee payer.');
  if (signers.some((k) => !k.equals(user) && !k.equals(mint))) refuse('an unexpected extra signer.');
  const seen = { create: 0, buy: 0, config: 0, split: 0 };
  let units = 1400000n, price = 0n;
  for (const ix of msg.compiledInstructions) {
    const id = keys.get(ix.programIdIndex), accts = ix.accountKeyIndexes.map((i) => keys.get(i)), data = Uint8Array.from(ix.data);
    const at = (i, key, why) => { if (!accts[i] || !accts[i].equals(key)) refuse(why); };
    if (id.equals(ComputeBudgetProgram.programId)) {
      const view = new DataView(data.buffer);
      if (data[0] === 2) units = BigInt(view.getUint32(1, true));
      else if (data[0] === 3) price = view.getBigUint64(1, true);
      else refuse('an unexpected compute setting.');
    } else if (id.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      if (data.length !== 1 || data[0] !== 1) refuse('an unexpected token account instruction.'); // 1 = create if missing
      at(0, user, 'a token account paid by someone else.'); at(2, user, 'a token account for someone else.'); at(3, mint, 'a token account for a different coin.');
    } else if (id.equals(PUMP_PROGRAM) && is(data, IX.createV2)) {
      seen.create++;
      at(0, mint, 'the launch is for a different coin.'); at(5, user, 'the launch is for a different wallet.');
      const r = reader(data), name = utf8(r), symbol = utf8(r), uri = utf8(r), creator = new PublicKey(r.bytes(32));
      if (name !== want.name || symbol !== want.symbol || uri !== want.uri) refuse('the coin details differ from your form.');
      if (!creator.equals(user)) refuse('you are not set as the creator.');
      if (r.u8() || r.u8() || r.u64() || r.u8() || !r.done()) refuse('the launch turns on an option you did not choose.'); // mayhem, cashback, custom fee, holder rewards
    } else if (id.equals(PUMP_PROGRAM) && is(data, IX.buyV2)) {
      seen.buy++;
      at(1, mint, 'the buy is for a different coin.'); at(13, user, 'the buy is for a different wallet.');
      const r = reader(data); r.u64();
      if (r.u64() > lamports + lamports / 100n) refuse('the buy can spend more SOL than your first buy.');
    } else if (id.equals(PUMP_PROGRAM) && is(data, IX.sweepCreatorFee)) {
      at(0, user, 'a fee sweep paid by someone else.'); at(2, mint, 'a fee sweep for a different coin.');
    } else if (id.equals(PUMP_FEES_PROGRAM) && is(data, IX.createFeeSharingConfig)) {
      seen.config++;
      at(2, user, 'a fee split set up by someone else.'); at(4, mint, 'a fee split for a different coin.');
    } else if (id.equals(PUMP_FEES_PROGRAM) && is(data, IX.updateFeeSharesV2)) {
      seen.split++;
      at(2, user, 'a fee split set up by someone else.'); at(4, mint, 'a fee split for a different coin.');
      const r = reader(data), n = r.u32(), got = [];
      for (let i = 0; i < n && i < 11; i++) got.push(new PublicKey(r.bytes(32)).toBase58() + ':' + r.u16());
      const expected = (want.shareholders || []).map((s) => s.address + ':' + s.shareBps);
      if (!r.done() || got.sort().join() !== expected.sort().join()) refuse('the creator fee split is not the one shown on the page.');
    } else refuse('an unknown instruction (' + id.toBase58() + ').');
  }
  if (units * price / 1000000n > MAX_PRIORITY_LAMPORTS) refuse('the priority fee is too high.');
  const part = want.part || 'all';
  const launch = part === 'split' ? 0 : 1, split = part !== 'launch' && want.shareholders ? 1 : 0;
  if (seen.create !== launch || seen.buy !== (launch && lamports > 0n ? 1 : 0) || seen.config !== split || seen.split !== split) refuse('the launch does not contain exactly the expected steps.');
}
