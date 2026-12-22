# Architecture

Design notes for the slot timechain program.

## One account per slot

Every Solana slot gets a deterministic address:

```
seeds = [b"slot", slot_number.to_le_bytes()]   (program id: 56fcWxqZ…)
```

The PDA is created lazily by `claim` — before that, the address simply does not exist.
**Claimed/not-claimed is "does the account exist"** — no registry, no map, no extra lookup.

## State machine

```
                       claim(price)
        ┌────────────────────────────────────┐
        │                                    ▼
   [ not claimed ]                      [ owned ]
        ▲                                    │  ▲
        │                          buy / revalue / topup
        │                                    │
        │                                    ▼
        └────────────── seize ── [ delinquent ]  (tax_due > escrow)
```

- **owned** — has an owner, a price, a non-empty escrow, `last_settle` in the past
- **delinquent** — computed, not stored: `accrued_tax(now) > escrow`. Any `seize` takes it.
- **not claimed** — the PDA has no account

There is no admin state, no pause, no allow-list. The only stored fields are the deed itself.

## Instruction flow (buy, the busiest path)

```
read  state          copy fields out of slot data (release the data borrow)
CPA   invoke()       system transfers:
                        buyer -> owner       price
                        buyer -> treasury    fee = 2% of price
                        buyer -> slot        one_year_tax(new_price)
MOVE  lamports       slot -> treasury       paid accrued tax
                     slot -> old owner      remaining escrow (refund)
WRITE slot data      owner = buyer, price = new_price, escrow = new_escrow, last_settle = now
```

Why this order: at every CPI boundary the runtime verifies that the **callee's account subset is
balanced** since the last checkpoint. A direct lamport move made *before* a later `invoke()` that
touches either account produces `InstructionError::UnbalancedInstruction`. The rule that works:

> **CPIs first, direct lamport moves second, account data write last.**

`claim` is the only instruction that creates accounts — `create_account` for the treasury PDA (lazy,
first ever claim) and for the slot PDA (with `rent + escrow` lamports), signed by PDA seeds.

## Escrow accounting

- `lamports(slot) = rent_exempt_min(80) + escrow`
- The program never touches the rent portion: every debit is bounded by `escrow`
- `one_year_tax(price) = price * 500 / 10_000`
- `accrued_tax = price * 500 * elapsed / (10_000 * 31_536_000)` — computed in `u128`, capped to `u64`

`last_settle` is advanced by every instruction that moves tax (buy / revalue / seize / settle).

## Why no oracle

The owner's own price is the only price input. The mechanism forces honesty because anyone can act
on it:

| owner says | consequence |
|---|---|
| price too high | they pay 5%/yr on that number |
| price too low | someone buys it immediately |

That is the entire "oracle".

## Determinism & rent

`Rent::get()?.minimum_balance(ACCOUNT_SIZE)` is used everywhere — never a constant, because rent
varies by cluster (devnet was 2,575 lamports/byte × 1.0 on the day of measurement; localnet 6,960/byte).

## Compute

Every path is a handful of system transfers plus one small state read/write. No `getProgramAccounts`
inside the program, no dynamic allocation, no hashing beyond the runtime's PDA derivation.
