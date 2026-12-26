#!/bin/sh
# Builds the codec and copies it into the site. Needs Rust with the
# wasm32-unknown-unknown target; everything else in web/ is served as written.
set -e
cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128,+bulk-memory -C link-arg=-s --remap-path-prefix=$HOME=/" \
  cargo build --release -p lightdrop-codec --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/lightdrop_codec.wasm web/codec.wasm
ls -l web/codec.wasm
