#!/usr/bin/env bash
# Type-check one crate for Windows on a Mac: clippy as CI runs it, then the
# test code. It finds errors in `cfg` code that a Mac build never compiles
# (#179). It builds and runs nothing, so only CI proves the tests and the
# installer.
#
#   scripts/windows-check.sh <crate folder>
#
# Needs: rustup target add x86_64-pc-windows-msvc
set -eu

stub="$(cd "$(dirname "$0")" && pwd)/windows-stub-cc.sh"
target=x86_64-pc-windows-msvc
for tool in CC CXX AR RC; do
  export "${tool}_x86_64_pc_windows_msvc=$stub"
done

cargo clippy --target "$target" --manifest-path "$1/Cargo.toml" -- -D warnings
cargo check --tests --target "$target" --manifest-path "$1/Cargo.toml"
