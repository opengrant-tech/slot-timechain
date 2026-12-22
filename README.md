# slot-timechain

**Every Solana slot is an ownable asset.**

Solana produces a slot roughly every 400 ms — 216,000 of them a day, 78.84 million a year. Each one has
its own blockhash, timestamp and history. `slot-timechain` turns that slot into a Harberger-taxed piece
of property: the owner names an asking price, anyone can buy at that price at any moment, and the owner
pays a 5%/year tax on the price they declared. Stop paying, and the slot is delinquent — anyone can
seize it.

- **Devnet program:** `56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1`
- **Live demo:** <https://www.opengrant.tech/slot>

> Experimental devnet software. No audit. Do not deploy to mainnet without one.

---

## How it works

| # | instruction | accounts | what happens |
|---|---|---|---|
| 0 | `claim(slot, price)` | `payer, slot, treasury, system` | creates the slot's deed; pays rent + 1 year of tax as escrow + a 0.005 SOL claim fee |
| 1 | `buy(slot, new_price)` | `buyer, slot, owner, treasury, system` | pays the owner's asking price (+ 2% fee to the treasury) and becomes the owner at `new_price` |
| 2 | `revalue(slot, new_price)` | `owner, slot, treasury, system` | owner changes the asking price; escrow is topped up or refunded to 5% of the new price |
| 3 | `topup(slot, amount)` | `payer, slot, system` | anyone adds to the escrow |
| 4 | `seize(slot, new_price)` | `seizer, slot, treasury, system` | once accrued tax exceeds escrow, anyone can take the slot |
| 5 | `settle(slot)` | `slot, treasury` | anyone pushes accrued tax from escrow to the treasury |

Instruction data is `[tag u8, slot u64 LE, arg u64 LE]` (17 bytes) except `settle` which reads 9 bytes.

**Tax.** `tax = price × 5% × elapsed_seconds / 31,536,000`, accrued lazily from `last_settle`.
Escrow must cover one year of tax at claim time — for a 0.05 SOL slot that is 0.0025 SOL. If accrued
tax ever exceeds the escrow, the slot is delinquent and `seize` is allowed.

**Fees.** Claim fee 0.005 SOL. Sale fee 2% of the asking price, paid by the buyer on top of the price.
Tax and fees go to the treasury PDA `["treasury"]`, lazily created on the first claim.

**Why a Harberger tax.** Without a tax the first squatter could hold a famous slot forever for free.
With the tax, the owner must keep paying for the value they claim — and anyone can prove them wrong
by buying at their price.

### Slot account

PDA `["slot", slot_number_u64_le]`, 80 bytes:

| offset | size | field |
|---|---|---|
| 0 | 1 | version = 1 |
| 1 | 32 | owner pubkey |
| 33 | 8 | price (lamports, u64 LE) |
| 41 | 8 | escrow (lamports, u64 LE) |
| 49 | 8 | last_settle (unix ts, i64 LE) |
| 57 | 8 | claimed_at (unix ts, i64 LE) |
| 65 | 1 | bump |
| 66 | 8 | slot number (u64 LE) |
| 74 | 6 | padding |

Account lamports = rent-exempt minimum (from `Rent::get()`) + escrow. The program never spends the
rent portion; only escrow is moved.

Full details, error codes and invariants: [`docs/PROTOCOL.md`](docs/PROTOCOL.md).

---

## Build and deploy

Requires the Solana CLI (`cargo-build-sbf`) and a funded devnet keypair.

```sh
cargo-build-sbf
solana program deploy target/deploy/slot_market.so --url devnet
```

Set the resulting program id in the client (`PROGRAM_ID` in `web/slot.html` and `tests/`).

## Tests

Node 18+ with `@solana/web3.js@1`:

```sh
npm i @solana/web3.js@1
WALLET=~/.config/solana/id.json RPC_URL=https://api.devnet.solana.com node tests/devnet-test.js
```

`tests/devnet-test.js` runs 20 assertions against devnet: claim maths, double-claim rejection, buy
(price, escrow, seller proceeds), revalue up/down, topup, settle, and the `seize` / non-owner /
future-slot guards.

`tests/tax-test.js` is the localnet accrual test: claim a 100,000 SOL slot, wait 6 s, settle and check
that the treasury delta equals the escrow delta (`951,293` lamports on our run).

Runtime pitfall worth knowing: Solana checks that the callee's account subset is balanced at every CPI
boundary. Do all `invoke()` CPIs first, then direct lamport moves (`try_borrow_mut_lamports`), then
write account data — otherwise the runtime returns `UnbalancedInstruction`.

---

## Web frontend

`web/slot.html` is the single-page client: live 96-slot grid, slot deeds, claim / buy / revalue /
topup / settle / seize through a browser wallet (Phantom) or a locally generated devnet demo wallet.
`web/slot_web3.js` is the bundled `@solana/web3.js` 1.99.0 (IIFE, global `solanaWeb3`).

## Repository layout

```
src/lib.rs          the on-chain program (solana-program 4, no Anchor)
Cargo.toml
tests/              devnet-test.js, tax-test.js
docs/PROTOCOL.md    instruction encodings, errors, invariants
web/                slot.html + bundled web3.js
```

## License

MIT — see [LICENSE](LICENSE).
