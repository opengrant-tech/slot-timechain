![slot-timechain — every Solana slot is an ownable asset](docs/banner.svg)

# slot-timechain

**Every Solana slot is an ownable asset.**

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![network](https://img.shields.io/badge/network-Solana%20devnet-9945FF)](https://explorer.solana.com/address/56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1?cluster=devnet)
[![tests](https://img.shields.io/badge/tests-20%2F20%20passing-brightgreen)](tests/devnet-test.js)
[![program](https://img.shields.io/badge/program-solana--program%204-000000)](https://crates.io/crates/solana-program)
[![ci](https://github.com/opengrant-tech/slot-timechain/actions/workflows/ci.yml/badge.svg)](https://github.com/opengrant-tech/slot-timechain/actions/workflows/ci.yml)

Solana produces a slot roughly every 400 ms — **216,000 a day, 78.84 million a year**. Each one is
unique: its own blockhash, its own timestamp, its own history. `slot-timechain` turns each slot into a
Harberger-taxed piece of property:

- the **owner** names an asking price
- **anyone** can buy at that price, at any moment — no listing, no approval
- the owner pays a **5%/year tax** on the price they declared, from a pre-funded escrow
- stop paying → the slot is **delinquent** → anyone can seize it

No oracle. No admin. No governance. The owner's own price is the only signal.

**Devnet program:** `56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1` · **Live demo:** <https://www.opengrant.tech/slot>

> Experimental devnet software. Not audited. Do not deploy to mainnet with real funds without an independent audit.

![slot-timechain client — live devnet slot grid, deed panel, buy](docs/demo.gif)

---

## How it works

```
                  ┌──────────────────────────── slot PDA ["slot", u64_le] ─────────────────────────────┐
                  │  owner · price · escrow · last_settle · claimed_at · bump · slot (80 bytes)          │
                  └───────────────────────────────────────────────────────────────────────────────────────┘

  claim ──►  payer pays rent + 12 months of tax as escrow + 0.005 SOL fee     ──►  owner = payer
  buy   ──►  buyer pays price (+ 2% fee)      old escrow → old owner          ──►  owner = buyer, new price
  revalue ►  owner moves the asking price      escrow adjusted to 5% of price ──►  price = new price
  topup ──►  anyone adds to the escrow
  settle ──► anyone pushes accrued tax (escrow → treasury)    permissionless keeper
  seize ──►  if accrued tax > escrow: leftover → treasury, seizer becomes owner at a new price
```

### Instructions

Data = `[tag u8][slot u64 LE][arg u64 LE]` (17 bytes; `settle` reads 9).

| # | instruction | accounts | effect |
|---|---|---|---|
| 0 | `claim(slot, price)` | `payer, slot, treasury, system` | creates the deed: rent + 1 year tax escrow + 0.005 SOL claim fee |
| 1 | `buy(slot, new_price)` | `buyer, slot, owner, treasury, system` | pays the asking price + 2% fee, becomes owner at `new_price` |
| 2 | `revalue(slot, new_price)` | `owner, slot, treasury, system` | owner moves the asking price; escrow topped up or refunded to 5% |
| 3 | `topup(slot, amount)` | `payer, slot, system` | anyone adds to the escrow |
| 4 | `seize(slot, new_price)` | `seizer, slot, treasury, system` | delinquent slot: anyone can take it |
| 5 | `settle(slot)` | `slot, treasury` | permissionless: accrued tax → treasury |

### The tax

```
tax_due   = price × 5% × (now − last_settle) / 31,536,000
one_year  = price × 5%              ← required escrow at claim / after buy / after revalue
fee       = price × 2%              ← paid by the buyer on top of the price
```

`last_settle` advances lazily whenever anyone touches the slot; `settle` is a permissionless keeper.
Escrow only covers tax — the rent portion is never spent. When `tax_due > escrow` the slot is
**delinquent** and anyone may `seize` it.

**Why a Harberger tax?** Without one, the first squatter owns a famous slot forever for free. With it,
the owner has to keep paying for the value they claim — and anyone who disagrees can prove it by
buying at their price.

### Slot account (80 bytes, PDA `["slot", slot_number_u64_le]`)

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

Invariant: `lamports == rent_exempt_min(80) + escrow`.

Instruction encodings, error codes, PDA derivation and the runtime ordering rule:
[`docs/PROTOCOL.md`](docs/PROTOCOL.md) · design notes: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

### Compute units, measured on devnet

`getTransaction.meta.computeUnitsConsumed` from real devnet transactions of the program (Dec 2026):

| # | instruction | CU | notes |
|---|---|---:|---|
| 5 | `settle` | **2,835 – 2,840** | permissionless keeper |
| 3 | `topup` | **4,265 – 4,270** | one system transfer |
| 2 | `revalue` | **3,480 – 11,149** | escrow refund vs. top-up path |
| 1 | `buy` | **8,845** | 3 transfers + escrow move + write |
| 0 | `claim` | **10,041 – 16,041** | first claim also creates the treasury PDA |
| 4 | `seize` | — | not exercised on devnet yet |

A 60 M CU block fits ~6,800 `buy`s or ~6,000 `claim`s — the program is nowhere near a compute
bottleneck.

---

## Quickstart

Requires the Solana CLI (`cargo-build-sbf`, solana-cli 4.x) and a funded devnet keypair.

```sh
# build + deploy
cargo-build-sbf
solana program deploy target/deploy/slot_market.so --url devnet
```

Then point the client at your program id (`PROGRAM` in `web/slot.html`, `PROGRAM_ID` in `tests/`).

```sh
# run the test suite (Node 18+, @solana/web3.js@1)
npm i @solana/web3.js@1
WALLET=~/.config/solana/id.json RPC_URL=https://api.devnet.solana.com node tests/devnet-test.js
```

`make` wraps the same steps: `make build`, `make deploy`, `make test`.

## Testing

| test | what it proves |
|---|---|
| `tests/devnet-test.js` | 20 assertions on devnet: claim maths, double-claim guard, buy (price, escrow, seller proceeds), revalue up/down, topup, settle, seize-guard, non-owner guard, future-slot guard |
| `tests/tax-test.js` | localnet accrual: claim a 100,000 SOL slot, wait 6 s, settle → treasury delta == escrow delta (`951,293` lamports) |

A runtime rule worth knowing (it cost us a day): the runtime checks that the callee's account subset
is balanced at **every CPI boundary**. Do all `invoke()` CPIs first, then direct lamport moves
(`try_borrow_mut_lamports`), then write account data — otherwise you get `UnbalancedInstruction`.

## Clients

**Web** — `web/slot.html` is a single-page client: live 96-slot grid, slot deeds, and
claim / buy / revalue / topup / settle / seize via Phantom or a locally generated devnet demo wallet
(`web/slot_web3.js` = bundled `@solana/web3.js` 1.99.0, IIFE, global `solanaWeb3`).

**JS helpers** — `client/slot-client.js` (CommonJS, `@solana/web3.js@1`):

```js
const slot = require('./client/slot-client');

slot.slotPda(535583580).toBase58();      // CYYNRbWdVa3qfP7orA21HPJcyJs5AZT1qwCTfNWZyKvV
slot.TREASURY.toBase58();                 // treasury PDA ["treasury"]
const ix = slot.claimIx(payer, 535583580, 50_000_000n);   // TransactionInstruction
const deed = slot.decodeSlot(accountInfo.data);
slot.oneYearTax(50_000_000n);             // 2_500_000n lamports
```

## Repository layout

```
src/lib.rs            on-chain program — solana-program 4, no Anchor, ~400 LOC
Cargo.toml
tests/devnet-test.js  20-assertion devnet suite
tests/tax-test.js     localnet tax-accrual check
docs/PROTOCOL.md      wire format, error codes, invariants
docs/ARCHITECTURE.md  design notes and state transitions
client/slot-client.js JS helpers: PDA, ix builders, deed decoder
web/slot.html         single-page client
web/slot_web3.js      bundled @solana/web3.js 1.99.0
.github/              CI (syntax + client checks)
Makefile              build / deploy / test
```

## Security

- Unaudited devnet experiment; **no value is at stake** (devnet SOL only).
- Anyone can buy at your price at any time — that is the mechanism, not a bug. Set a price you would
  actually accept.
- No admin key, no pause, no upgrade authority role in the program logic; only standard Solana
  upgradeable-loader authority (devnet deploy key).
- Found a bug? Open a private security advisory on GitHub (see [SECURITY.md](SECURITY.md)).

## Roadmap

- [ ] client SDK (JS) — PDA derivation, instruction builders, deed decoder
- [ ] mainnet dry-run with an audit (not before)
- [ ] "moments" index: map dates/events → slot numbers
- [ ] slot page with blockhash + blockTime → share cards

## License

MIT — see [LICENSE](LICENSE).
