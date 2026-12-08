// Checks the pre-signing guards. Needs the installed packages (npm install). Run with: npm run test:guard
import assert from 'node:assert';
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PUMP_SDK } from '@pump-fun/pump-sdk';
import { inspect } from '../src/guard.js';
import { inspectPump } from '../src/guard-pump.js';

const user = Keypair.generate().publicKey, mint = Keypair.generate().publicKey, platform = Keypair.generate().publicKey;
const program = new PublicKey('DRay6fNdQ5J82H7xV6uq2aV3mNrUZ1J4PgSKsWgptcm6');
const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, user);
const key = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const launch = new TransactionInstruction({ programId: program, keys: [key(user, true), key(mint, true), key(platform)], data: Buffer.from([1]) });
const pay = (to, lamports) => SystemProgram.transfer({ fromPubkey: user, toPubkey: to, lamports });
function run(instructions) {
  const msg = new TransactionMessage({ payerKey: user, recentBlockhash: '11111111111111111111111111111111', instructions }).compileToV0Message();
  inspect(msg, msg.getAccountKeys(), { user, mint, program, platform, lamports: 1000, first: true });
}
run([launch, pay(wsol, 1000)]);
assert.throws(() => run([launch, pay(wsol, 1001)]), /more SOL/);
assert.throws(() => run([launch, pay(Keypair.generate().publicKey, 1)]), /SOL transfer/);
assert.throws(() => run([pay(wsol, 1000)]), /no launch/);
assert.throws(() => run([launch, new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) })]), /unknown program/);

// pump.fun: built with the real SDK, no network needed.
const platformWallet = Keypair.generate().publicKey;
const coin = { name: 'Block Party', symbol: 'BLOCK', uri: 'https://example.test/m.json' };
const shares = (bps) => [{ address: user, shareBps: 10000 - bps }, { address: platformWallet, shareBps: bps }];
const want = { user, mint, ...coin, lamports: 0, shareholders: shares(100).map((s) => ({ address: s.address.toBase58(), shareBps: s.shareBps })) };
async function pumpIxs({ uri = coin.uri, creator = user, bps = 100 } = {}) {
  return [
    await PUMP_SDK.createV2Instruction({ mint, ...coin, uri, creator, user, mayhemMode: false }),
    await PUMP_SDK.createFeeSharingConfig({ creator: user, mint, pool: null }),
    await PUMP_SDK.updateFeeSharesV2({ authority: user, mint, currentShareholders: [user], newShareholders: shares(bps), quoteMint: NATIVE_MINT, quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurveComplete: false }),
  ];
}
function runPump(instructions) {
  const msg = new TransactionMessage({ payerKey: user, recentBlockhash: '11111111111111111111111111111111', instructions }).compileToV0Message();
  inspectPump(msg, msg.getAccountKeys(), want);
}
(async () => {
const good = await pumpIxs();
runPump(good);
assert.throws(() => runPump(good.slice(0, 1)), /expected steps/);
assert.throws(() => runPump([...good, pay(Keypair.generate().publicKey, 1)]), /unknown instruction/);
const bigger = await pumpIxs({ bps: 500 }), elsewhere = await pumpIxs({ uri: 'https://example.test/other.json' }), notMine = await pumpIxs({ creator: Keypair.generate().publicKey });
assert.throws(() => runPump(bigger), /fee split/);
assert.throws(() => runPump(elsewhere), /coin details/);
assert.throws(() => runPump(notMine), /creator/);
console.log('Guard tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
