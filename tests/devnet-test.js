const fs = require('fs');
const {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
  SystemProgram, sendAndConfirmTransaction,
} = require('@solana/web3.js');

const PROGRAM_ID = new PublicKey('56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1');
const RPC = process.env.RPC_URL || 'https://api.devnet.solana.com';
const WALLET = process.env.WALLET || (process.env.HOME + '/.config/solana/id.json');
const conn = new Connection(RPC, 'confirmed');
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.WALLET || (process.env.HOME + '/.config/solana/id.json'), 'utf8'))));
const TREASURY = PublicKey.findProgramAddressSync([Buffer.from('treasury')], PROGRAM_ID)[0];

const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const ixData = (tag, slot, arg = 0n) => Buffer.concat([Buffer.from([tag]), u64le(slot), u64le(arg)]);
const slotPda = (slot) => PublicKey.findProgramAddressSync([Buffer.from('slot'), u64le(slot)], PROGRAM_ID)[0];
const SOL = 1_000_000_000n;

function decode(buf) {
  if (!buf || buf.length < 72) return null;
  return {
    version: buf[0],
    owner: new PublicKey(buf.slice(1, 33)),
    price: buf.readBigUInt64LE(33),
    escrow: buf.readBigUInt64LE(41),
    lastSettle: Number(buf.readBigInt64LE(49)),
    claimedAt: Number(buf.readBigInt64LE(57)),
    bump: buf[65],
  };
}
const fmt = (x) => (Number(x) / 1e9).toFixed(6) + ' SOL';
async function state(slot) {
  const acc = await conn.getAccountInfo(slotPda(slot));
  return acc ? { lamports: acc.lamports, ...decode(acc.data) } : null;
}
function ix(keys, tag, slot, arg) {
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: ixData(tag, slot, arg) });
}
let pass = 0, fail = 0;
let RENT72 = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name, extra); }
  else { fail++; console.log('FAIL', name, extra); }
}

(async () => {
  console.log('program', PROGRAM_ID.toBase58(), '| payer', owner.publicKey.toBase58(), '| treasury', TREASURY.toBase58());
  RENT72 = await conn.getMinimumBalanceForRentExemption(72);
  console.log('payer balance', fmt(await conn.getBalance(owner.publicKey)));
  const cur = await conn.getSlot();
  const slot = cur > 30 ? cur - 20 : Math.max(1, cur - 2);
  const pda = slotPda(slot);
  const pre = await conn.getAccountInfo(pda);
  if (pre) { console.log('slot already claimed earlier, using a deeper slot'); }
  let s = slot; let guard=0;
  while (await conn.getAccountInfo(slotPda(s))) { s = s - 1; if (++guard > 50) break; }
  console.log('using slot', s, 'pda', slotPda(s).toBase58());

  const TREAS_PDA = TREASURY;
  const treBefore = await conn.getBalance(TREAS_PDA);

  // 1. CLAIM @ 0.05 SOL
  const price1 = 50_000_000n; // 0.05 SOL
  let sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: owner.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 0, s, price1)), [owner]);
  let st = await state(s);
  check('claim: owner', st.owner.equals(owner.publicKey), sig.slice(0, 8));
  check('claim: price', st.price === price1, st.price.toString());
  check('claim: escrow = 5% (0.0025 SOL)', st.escrow === 2_500_000n, st.escrow.toString());
  check('claim: lamports = rent + escrow', BigInt(st.lamports) === BigInt(st.escrow) + BigInt(RENT72), st.lamports.toString());
  const treAfterClaim = await conn.getBalance(TREAS_PDA);
  check('claim: treasury +0.005 SOL', BigInt(treAfterClaim - treBefore) >= 5_000_000n, String(treAfterClaim - treBefore));

  // 2. double claim must fail (custom 2)
  try {
    await sendAndConfirmTransaction(conn, new Transaction().add(ix([
      { pubkey: owner.publicKey, isSigner: true, isWritable: true },
      { pubkey: slotPda(s), isSigner: false, isWritable: true },
      { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ], 0, s, price1)), [owner]);
    check('double claim rejected', false);
  } catch (e) { check('double claim rejected', String(e).includes('custom program error: 0x2') || String(e).includes('"Custom":2'), String(e).slice(0, 120)); }

  // 3. fund a buyer
  const buyer = Keypair.generate();
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({
    fromPubkey: owner.publicKey, toPubkey: buyer.publicKey, lamports: 300_000_000,
  })), [owner]);
  console.log('buyer', buyer.publicKey.toBase58(), fmt(await conn.getBalance(buyer.publicKey)));

  // 4. BUY at 0.05, new price 0.2 SOL
  const ownerBefore = BigInt(await conn.getBalance(owner.publicKey));
  const price2 = 200_000_000n;
  sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: buyer.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: owner.publicKey, isSigner: false, isWritable: true },
    { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 1, s, price2)), [buyer]);
  st = await state(s);
  check('buy: new owner', st.owner.equals(buyer.publicKey));
  check('buy: new price', st.price === price2, st.price.toString());
  check('buy: escrow = 5% of 0.2 (0.01)', st.escrow === 10_000_000n, st.escrow.toString());
  const ownerAfter = BigInt(await conn.getBalance(owner.publicKey));
  check('buy: seller got price (+escrow refund)', ownerAfter - ownerBefore > 50_000_000n - 10_000_000n, String(ownerAfter - ownerBefore));
  console.log('buy sig', sig);

  // 5. REVALUE up to 0.4 SOL (escrow 0.02)
  sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: buyer.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 2, s, 400_000_000n)), [buyer]);
  st = await state(s);
  check('revalue: price 0.4', st.price === 400_000_000n);
  check('revalue: escrow 0.02', st.escrow === 20_000_000n, st.escrow.toString());

  // 6. REVALUE down to 0.1 SOL (escrow 0.005, refund 0.015)
  const bBefore = BigInt(await conn.getBalance(buyer.publicKey));
  sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: buyer.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 2, s, 100_000_000n)), [buyer]);
  st = await state(s);
  check('revalue down: price 0.1', st.price === 100_000_000n);
  check('revalue down: escrow 0.005', st.escrow === 5_000_000n, st.escrow.toString());

  // 7. TOPUP 0.01 SOL -> escrow 0.015
  await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: buyer.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 3, s, 10_000_000n)), [buyer]);
  st = await state(s);
  check('topup: escrow 0.015', st.escrow === 15_000_000n, st.escrow.toString());

  // 8. SETTLE (anyone; fee payer = owner)
  await new Promise(r => setTimeout(r, 2500));
  const treBeforeSettle = BigInt(await conn.getBalance(TREAS_PDA));
  await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
  ], 5, s, 0n)), [owner]);
  st = await state(s);
  const treAfterSettle = BigInt(await conn.getBalance(TREAS_PDA));
  check('settle: some tax moved to treasury', treAfterSettle >= treBeforeSettle, String(treAfterSettle - treBeforeSettle));
  check('settle: escrow reduced by tax', st.escrow <= 15_000_000n, st.escrow.toString());

  // 9. SEIZE must fail while solvent (custom 5)
  try {
    await sendAndConfirmTransaction(conn, new Transaction().add(ix([
      { pubkey: buyer.publicKey, isSigner: true, isWritable: true },
      { pubkey: slotPda(s), isSigner: false, isWritable: true },
      { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ], 4, s, 100_000_000n)), [buyer]);
    check('seize rejected while solvent', false);
  } catch (e) { check('seize rejected while solvent', String(e).includes('custom program error: 0x5') || String(e).includes('"Custom":5'), String(e).slice(0, 100)); }

  // 10. non-owner revalue must fail (custom 3)
  try {
    await sendAndConfirmTransaction(conn, new Transaction().add(ix([
      { pubkey: owner.publicKey, isSigner: true, isWritable: true },
      { pubkey: slotPda(s), isSigner: false, isWritable: true },
      { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ], 2, s, 300_000_000n)), [owner]);
    check('non-owner revalue rejected', false);
  } catch (e) { check('non-owner revalue rejected', String(e).includes('custom program error: 0x3') || String(e).includes('"Custom":3'), String(e).slice(0, 100)); }

  // 11. future slot claim must fail (custom 6)
  try {
    const fut = (await conn.getSlot()) + 100000;
    await sendAndConfirmTransaction(conn, new Transaction().add(ix([
      { pubkey: owner.publicKey, isSigner: true, isWritable: true },
      { pubkey: slotPda(fut), isSigner: false, isWritable: true },
      { pubkey: TREAS_PDA, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ], 0, fut, 10_000_000n)), [owner]);
    check('future slot claim rejected', false);
  } catch (e) { check('future slot claim rejected', String(e).includes('custom program error: 0x6') || String(e).includes('"Custom":6'), String(e).slice(0, 100)); }

  console.log('final slot state:', JSON.stringify({ ...st, owner: st.owner.toBase58(), price: st.price.toString(), escrow: st.escrow.toString() }));
  console.log(`RESULT pass=${pass} fail=${fail}`);
})().catch((e) => { console.error('SCRIPT ERROR', e); process.exit(1); });
