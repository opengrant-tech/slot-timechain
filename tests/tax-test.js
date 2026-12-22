const fs = require('fs');
const {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
  SystemProgram, sendAndConfirmTransaction,
} = require('@solana/web3.js');
const PROGRAM_ID = new PublicKey('56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1');
const conn = new Connection(process.env.RPC_URL || 'http://127.0.0.1:8899', 'confirmed');
const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.WALLET || (process.env.HOME + '/.config/solana/id.json'), 'utf8'))));
const TREASURY = PublicKey.findProgramAddressSync([Buffer.from('treasury')], PROGRAM_ID)[0];
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const slotPda = (slot) => PublicKey.findProgramAddressSync([Buffer.from('slot'), u64le(slot)], PROGRAM_ID)[0];
const ix = (keys, tag, slot, arg) => new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([Buffer.from([tag]), u64le(slot), u64le(arg)]) });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const cur = await conn.getSlot();
  let s = cur - 5;
  while (await conn.getAccountInfo(slotPda(s))) s -= 1;
  const price = 100_000n * 1_000_000_000n; // 100,000 SOL
  const tre0 = BigInt(await conn.getBalance(TREASURY));
  await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: owner.publicKey, isSigner: true, isWritable: true },
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREASURY, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], 0, s, price)), [owner]);
  const acc = await conn.getAccountInfo(slotPda(s));
  const escrow0 = acc.data.readBigUInt64LE(41);
  console.log('claimed slot', s, 'escrow', escrow0.toString());
  console.log('waiting 6s for tax to accrue...');
  await sleep(6000);
  await sendAndConfirmTransaction(conn, new Transaction().add(ix([
    { pubkey: slotPda(s), isSigner: false, isWritable: true },
    { pubkey: TREASURY, isSigner: false, isWritable: true },
  ], 5, s, 0n)), [owner]);
  const acc2 = await conn.getAccountInfo(slotPda(s));
  const escrow1 = acc2.data.readBigUInt64LE(41);
  const tre1 = BigInt(await conn.getBalance(TREASURY));
  const paid = escrow0 - escrow1;
  console.log('after settle escrow', escrow1.toString(), 'paid', paid.toString(), 'treasury delta', (tre1 - tre0).toString());
  console.log(paid > 0n && tre1 - tre0 === paid ? 'PASS tax accrual+settle' : 'FAIL tax accrual+settle');
})().catch(e => { console.error('ERR', e.message.slice(0, 300)); process.exit(1); });
