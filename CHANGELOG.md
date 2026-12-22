# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning [SemVer](https://semver.org/).

## [0.1.0] — 2026-12-22

### Added

- On-chain program (`src/lib.rs`): Harberger-taxed slot deeds on Solana devnet.
  - instructions: `claim`, `buy`, `revalue`, `topup`, `seize`, `settle`
  - 80-byte slot PDA `["slot", slot_u64_le]`, treasury PDA `["treasury"]`
  - 5%/yr tax from a pre-funded escrow, 2% sale fee, 0.005 SOL claim fee
- Devnet program id: `56fcWxqZ5HQ2sZsdgy1AxcxxsfMKWvEgH6xGNJPiEcz1`
- Tests: 20-assertion devnet suite (`tests/devnet-test.js`), localnet tax-accrual check
  (`tests/tax-test.js`)
- Web client (`web/slot.html`) with live 96-slot grid, deeds, and all six instructions
- Client helpers (`client/slot-client.js`): PDA derivation, instruction builders, deed decoder
- Docs: `docs/PROTOCOL.md` (wire format, errors, invariants), `docs/ARCHITECTURE.md` (design notes)

### Fixed during development

- `solana-program` 4 no longer re-exports `system_instruction` / `system_program` — use
  `solana-system-interface` (feature `bincode`).
- `UnbalancedInstruction` at CPI boundaries: do CPIs first, direct lamport moves second, data write
  last.
- Python PDA derivation: bump goes **before** the program id in the sha256 input, and the candidate
  is valid when the hash is **not** a point on the ed25519 curve.
