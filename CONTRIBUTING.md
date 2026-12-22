# Contributing

Thanks for taking a look. This is a small devnet experiment — issues and pull requests are welcome.

## Ground rules

- **Keep it small.** The program is ~400 lines of Rust with no Anchor and no admin surface. A PR that
  adds a framework, a governance switch, or an upgrade path will be asked to justify itself.
- **One logical change per PR.** Small diffs get reviewed; big refactors need an issue first.
- **No breaking wire changes without a new tag.** Instruction data is
  `[tag u8][slot u64 LE][arg u64 LE]`; error codes are documented in `docs/PROTOCOL.md`.

## Dev setup

```sh
# Solana CLI 4.x (cargo-build-sbf), Node 18+
cargo-build-sbf                       # build target/deploy/slot_market.so
solana program deploy target/deploy/slot_market.so --url devnet
npm i @solana/web3.js@1
WALLET=~/.config/solana/id.json node tests/devnet-test.js
```

Localnet tax-accrual check:

```sh
RPC_URL=http://127.0.0.1:8899 WALLET=~/.config/solana/id.json node tests/tax-test.js
```

## Before you open a PR

- `cargo fmt` (the program is rustfmt-clean)
- `node --check tests/devnet-test.js client/slot-client.js`
- run `tests/devnet-test.js` against devnet — it prints `RESULT pass=N fail=0`
- if you touched the math, add or update an assertion

## Commit messages

Imperative mood, one line: `fix: reject future slots`, `test: add tax-accrual check`,
`docs: clarify escrow invariant`. Body optional.

## Reporting bugs

Open a normal issue for non-security bugs. For anything that could be exploited (wrong lamport math,
account confusion, missing signer check) use GitHub's private vulnerability reporting — see
[SECURITY.md](SECURITY.md).

By contributing you agree that your contributions are licensed under the MIT license (see `LICENSE`).
