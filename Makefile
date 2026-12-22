# slot-timechain — dev tasks
SHELL := /bin/bash

.PHONY: build deploy test tax-test fmt clean

build:
	cargo-build-sbf

deploy:
	solana program deploy target/deploy/slot_market.so --url devnet

test:
	node tests/devnet-test.js

tax-test:
	node tests/tax-test.js

fmt:
	cargo fmt

clean:
	cargo clean
