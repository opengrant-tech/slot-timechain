# Slot protocol

## Constants

| name | value |
|---|---|
| `ACCOUNT_SIZE` | 80 bytes |
| `TAX_BPS` | 500 (5% of price per year) |
| `FEE_BPS` | 200 (2% of price per sale) |
| `YEAR_SECS` | 31,536,000 |
| `CLAIM_FEE` | 5,000,000 lamports (0.005 SOL) |

`one_year_tax(price) = price * 500 / 10_000`
`accrued_tax(price, last_settle, now) = price * 500 * (now - last_settle) / (10_000 * 31_536_000)`
`fee(price) = price * 200 / 10_000`

All arithmetic is done in `u128` internally and cast to `u64`.

## Accounts

### Slot PDA

Seeds: `[b"slot", slot_number.to_le_bytes()]`, bump stored at offset 65.

| offset | size | field |
|---|---|---|
| 0 | 1 | version = 1 |
| 1 | 32 | owner |
| 33 | 8 | price (u64 LE) |
| 41 | 8 | escrow (u64 LE) |
| 49 | 8 | last_settle (i64 LE) |
| 57 | 8 | claimed_at (i64 LE) |
| 65 | 1 | bump |
| 66 | 8 | slot number (u64 LE) |
| 74 | 6 | padding |

Invariant: `lamports == rent_exempt_min(80) + escrow`. Only the escrow portion is ever spent.

### Treasury PDA

Seeds: `[b"treasury"]`. Created lazily (system-owned, 0 data) on the first claim.

## Instructions

All instruction data is 17 bytes: `[tag u8][slot u64 LE][arg u64 LE]`. `settle` only reads 9 bytes
(`[tag][slot]`).

### 0 — claim(slot, price)

Accounts: `[payer(signer,writable), slot(writable), treasury(writable), system]`

- `price > 0`, `slot < clock.slot` (must be a past or current slot)
- slot PDA must be system-owned with no data
- creates treasury if its lamports are 0, then creates the slot account with
  `rent + one_year_tax(price)` lamports and transfers `CLAIM_FEE` to the treasury
- state: owner = payer, escrow = one_year_tax(price), last_settle = claimed_at = now

### 1 — buy(slot, new_price)

Accounts: `[buyer(signer,writable), slot(writable), owner(writable), treasury(writable), system]`

- settles accrued tax from escrow to treasury
- buyer pays `price` to the owner and `fee(price)` to the treasury
- remaining escrow is refunded to the old owner
- buyer funds `one_year_tax(new_price)` as the new escrow; owner = buyer, price = new_price

### 2 — revalue(slot, new_price)

Accounts: `[owner(signer,writable), slot(writable), treasury(writable), system]`

- only the owner
- settles accrued tax
- adjusts escrow to exactly `one_year_tax(new_price)` — pulls the difference from the owner or refunds it
- price = new_price

### 3 — topup(slot, amount)

Accounts: `[payer(signer,writable), slot(writable), system]`

- anyone can top up the escrow; `amount > 0`

### 4 — seize(slot, new_price)

Accounts: `[seizer(signer,writable), slot(writable), treasury(writable), system]`

- allowed only when `accrued_tax > escrow` (delinquent)
- remaining escrow goes to the treasury
- seizer funds `one_year_tax(new_price)` as escrow and becomes owner

### 5 — settle(slot)

Accounts: `[slot(writable), treasury(writable)]`

- permissionless; moves `min(accrued_tax, escrow)` from escrow to the treasury, updates `last_settle`

## Error codes (`ProgramError::Custom`)

| code | meaning |
|---:|---|
| 1 | bad account (wrong PDA / owner / program) |
| 2 | already claimed |
| 3 | not owner |
| 4 | zero price |
| 5 | not delinquent |
| 6 | future slot |
| 7 | bad treasury address |
| 8 | self buy |
| 9 | owner account mismatch |
| 10 | bad account data |
| 11 | zero amount |

## Runtime note

At every CPI boundary the runtime verifies that the callee's account subset is balanced since the
last checkpoint. Direct lamport moves (`try_borrow_mut_lamports`) made before a later `invoke()` that
touches either account produce `InstructionError::UnbalancedInstruction`.

Ordering rule used throughout the program:

1. read state (copy out of the account data)
2. `invoke()` all system transfers (CPIs)
3. direct lamport moves
4. write state

## Rent

Use `Rent::get()?.minimum_balance(ACCOUNT_SIZE)`. It differs per cluster: devnet rent was
2,575 lamports/byte × 1.0 (`(len + 128) × 2575`), localnet 6,960/byte — never hardcode.
