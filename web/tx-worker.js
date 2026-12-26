// Makes frames ahead of time and hands them over as they are used up.
import { loadCodec } from './codec.js';

// Failures inside promises must reach the page, which listens for `error`.
self.addEventListener('unhandledrejection', (e) => setTimeout(() => { throw e.reason; }));

const AHEAD = 6;
let codec;
let tx = 0;
let mode;
let out = 0;
let waiting = 0;
let ready = 0;
let looping = false;

self.onmessage = async ({ data: m }) => {
  if (m.type === 'start') {
    codec = await loadCodec();
    const { x, bytes } = codec;
    const p = x.alloc(m.data.length);
    bytes(p, m.data.length).set(m.data);
    const q = x.alloc(m.meta.length);
    bytes(q, m.meta.length).set(m.meta);
    const session = crypto.getRandomValues(new Uint16Array(1))[0];
    mode = m.mode;
    tx = x.tx_new(p, m.data.length, session, q, m.meta.length, mode.nx, mode.ny, mode.planes);
    postMessage({ type: 'total', total: x.tx_total(tx) });
    waiting = AHEAD;
  } else if (m.type === 'mode') {
    mode = m.mode;
    codec.x.tx_mode(tx, mode.nx, mode.ny, mode.planes);
    waiting = AHEAD;
    ready = 0;
  } else if (m.type === 'used' && m.gen === mode.gen) {
    ready--;
    waiting++;
  }
  if (tx && !looping) loop();
};

const pause = () => new Promise((r) => setTimeout(r));

async function loop() {
  looping = true;
  for (;;) {
    if (waiting > 0) {
      frame();
      waiting--;
      ready++;
    } else if (!codec.x.tx_prepare(tx)) {
      break;
    }
    if (waiting <= 0) await pause();
  }
  looping = false;
}

function frame() {
  const { x, bytes } = codec;
  const w = mode.nx * 45 + 5;
  const h = mode.ny * 45 + 5;
  const n = w * h * 4;
  if (!out) out = x.alloc(700 * 700 * 4);
  x.tx_frame(tx, out);
  const px = new Uint8ClampedArray(bytes(out, n));
  postMessage({ type: 'frame', px, w, h, gen: mode.gen, sent: x.tx_sent(tx) }, [px.buffer]);
}
