// slot-timechain — tiny JS client helpers (CommonJS).
// Requires @solana/web3.js@1.
//
//   const slot = require('./client/slot-client');
//   const ix = slot.claim(slot.slotPda(123), 50_000_000);   // TransactionInstruction
//   const state = slot.decodeSlot(accountInfo.data);
'use strict';

const { PublicKey, TransactionInstruction, SystemProgram } = require('@solana/web3.js');

const PROGRAM_ID = new PublicKey(process.env.SLOT_PROGRAM_ID || '56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1');
const TREASURY = PublicKey.findProgramAddressSync([Buffer.from('treasury')], PROGRAM_ID)[0];

const TAG = { CLAIM: 0, BUY: 1, REVALUE: 2, TOPUP: 3, SEIZE: 4, SETTLE: 5 };
const ACCOUNT_SIZE = 80;

function u64le(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function slotPda(slot) {
  return PublicKey.findProgramAddressSync([Buffer.from('slot'), u64le(slot)], PROGRAM_ID)[0];
}

function encodeData(tag, slot, arg = 0n) {
  return Buffer.concat([Buffer.from([tag]), u64le(slot), u64le(arg)]);
}

function decodeSlot(buf) {
  if (!buf || buf.length < ACCOUNT_SIZE || buf[0] !== 1) return null;
  return {
    version: buf[0],
    owner: new PublicKey(buf.subarray(1, 33)),
    price: buf.readBigUInt64LE(33),
    escrow: buf.readBigUInt64LE(41),
    lastSettle: Number(buf.readBigInt64LE(49)),
    claimedAt: Number(buf.readBigInt64LE(57)),
    bump: buf[65],
    slot: Number(buf.readBigUInt64LE(66)),
  };
}

function ix(tag, keys, slot, arg) {
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: encodeData(tag, slot, arg) });
}

const K = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });

// Builder helpers take the signer pubkey explicitly and return the full key list.

function claimIx(payer, slot, price) {
  return ix(TAG.CLAIM, [
    K(payer, true, true),
    K(slotPda(slot), false, true),
    K(TREASURY, false, true),
    K(SystemProgram.programId, false, false),
  ], slot, price);
}

function buyIx(buyer, slot, owner, newPrice) {
  return ix(TAG.BUY, [
    K(buyer, true, true),
    K(slotPda(slot), false, true),
    K(owner, false, true),
    K(TREASURY, false, true),
    K(SystemProgram.programId, false, false),
  ], slot, newPrice);
}

function revalueIx(owner, slot, newPrice) {
  return ix(TAG.REVALUE, [
    K(owner, true, true),
    K(slotPda(slot), false, true),
    K(TREASURY, false, true),
    K(SystemProgram.programId, false, false),
  ], slot, newPrice);
}

function topupIx(payer, slot, amount) {
  return ix(TAG.TOPUP, [
    K(payer, true, true),
    K(slotPda(slot), false, true),
    K(SystemProgram.programId, false, false),
  ], slot, amount);
}

function seizeIx(seizer, slot, newPrice) {
  return ix(TAG.SEIZE, [
    K(seizer, true, true),
    K(slotPda(slot), false, true),
    K(TREASURY, false, true),
    K(SystemProgram.programId, false, false),
  ], slot, newPrice);
}

function settleIx(slot) {
  return ix(TAG.SETTLE, [
    K(slotPda(slot), false, true),
    K(TREASURY, false, true),
  ], slot, 0n);
}

const oneYearTax = (price) => (BigInt(price) * 500n) / 10000n;
const saleFee = (price) => (BigInt(price) * 200n) / 10000n;

module.exports = {
  PROGRAM_ID, TREASURY, TAG, ACCOUNT_SIZE,
  slotPda, encodeData, decodeSlot,
  claimIx, buyIx, revalueIx, topupIx, seizeIx, settleIx,
  oneYearTax, saleFee,
};
