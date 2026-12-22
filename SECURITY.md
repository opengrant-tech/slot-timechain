# Security

## Reporting a vulnerability

**Do not open a public issue for security bugs.**

Use GitHub's private vulnerability reporting: on this repository open the **Security** tab →
**Report a vulnerability**. Include the affected instruction, the account list you used, and (if
possible) a reproduction.

We aim to respond within 72 hours.

## Scope

The on-chain program (`src/lib.rs`) and its client helpers (`client/slot-client.js`).

Things that count:

- lamport accounting: any way to withdraw more than `escrow` from a slot account, or to spend the
  rent reserve
- ownership: revalue / topup paths that do not require the right signer
- account confusion: passing a different PDA, a non-program account, or a mismatched owner account
- PDA derivation / bump handling
- arithmetic overflow or truncation in the tax / fee formulas

## Out of scope

- **Devnet only.** The program is deployed on Solana devnet with no real value. There is no bug
  bounty.
- The web client's locally stored demo wallet (a burner keypair in `localStorage`, generated in-page,
  devnet only) is not a secret.
- DoS via transaction fees, RPC rate limits, or the public devnet faucet.
- The fact that anyone can buy a slot at the owner's price — that is the design.

## Known limitations

- Not audited. Do not deploy to mainnet with real funds without an independent audit.
- The slot's blockhash / blockTime are shown by the indexer (RPC `getBlock`), not verified on-chain —
  the program stores only the slot number and the deed.
- `settle` is permissionless and lazy; tax accrues by formula, not by a keeper.
