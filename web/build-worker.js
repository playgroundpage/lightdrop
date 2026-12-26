// Collects packets and rebuilds the transfer.
import { loadCodec } from './codec.js';

// Failures inside promises must reach the page, which listens for `error`.
self.addEventListener('unhandledrejection', (e) => setTimeout(() => { throw e.reason; }));

const SLICES = 512;
const ready = loadCodec();
let rs = 0;
let map = 0;
let finished = false;
let lastMap = 0;

self.onmessage = async ({ data: packets }) => {
  const { x, bytes } = await ready;
  if (finished) return;
  if (!rs) {
    rs = x.rs_new();
    map = x.alloc(SLICES);
  }
  const p = x.alloc(packets.length);
  bytes(p, packets.length).set(packets);
  x.rs_push(rs, p, packets.length / x.packet_size());
  x.dealloc(p, packets.length);

  const need = x.rs_get(rs, 2);
  const state = {
    session: x.rs_get(rs, 0),
    bytes: x.rs_get(rs, 1),
    need,
    have: x.rs_get(rs, 3),
    meta: need ? bytes(x.rs_meta(rs), x.meta_size()).slice() : null,
  };
  finished = x.rs_get(rs, 4) === 1;
  const now = performance.now();
  if (need && (finished || now - lastMap > 60)) {
    lastMap = now;
    x.rs_map(rs, map, SLICES);
    state.map = bytes(map, SLICES).slice();
  }
  if (finished) {
    state.data = bytes(x.rs_take(rs), state.bytes).slice();
    postMessage(state, [state.data.buffer]);
  } else {
    postMessage(state);
  }
};
