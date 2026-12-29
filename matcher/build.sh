#!/bin/sh
# Rebuilds matcher.wasm for the phone.
cd "$(dirname "$0")/.." && clang --target=wasm32 -O3 -msimd128 -ffast-math -nostdlib -fno-builtin \
  -Wl,--no-entry -Wl,-z,stack-size=65536 -Wl,--export=image_buffer -Wl,--export=card_buffer -Wl,--export=index_buffer \
  -Wl,--export=score_buffer -Wl,--export=dim -Wl,--export=max_cards -Wl,--export=prepare -Wl,--export=search -Wl,--export=locate -Wl,--export=solid -Wl,--export=raw_buffer -Wl,--export=lean -Wl,--export=turn -Wl,--export=box_buffer -Wl,--export=set_effort \
  -o matcher.wasm matcher/match.c
