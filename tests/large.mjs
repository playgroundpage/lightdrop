// Sends a large transfer through the WebAssembly codec with 20% loss and a late
// start, checks the result, and reports the longest stalls on each side.
// node tests/large.mjs [megabytes]
import fs from 'node:fs';
import path from 'node:path';
const wasm = fs.readFileSync(path.resolve(import.meta.dirname, '../web/codec.wasm'));
const load = async () => (await WebAssembly.instantiate(wasm)).instance.exports;
const n = Math.round(+(process.argv[2] ?? 20) * 1e6);
const data = new Uint8Array(n);
for (let i = 0, s = 1; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; data[i] = s >> 16; }

const t = await load();
const p = t.alloc(n);
new Uint8Array(t.memory.buffer, p, n).set(data);
const m = t.alloc(166);
const tx = t.tx_new(p, n, 5, m, 166, 6, 4, 3);
const px = t.alloc(700 * 700 * 4);
const most = (f) => { const a = performance.now(); const r = f(); const d = performance.now() - a; return [d, r]; };
let prep = 0;
for (;;) { const [d, more] = most(() => t.tx_prepare(tx)); if (!more) break; prep = Math.max(prep, d); }
let frame = 0;
for (let i = 0; i < 200; i++) frame = Math.max(frame, most(() => t.tx_frame(tx, px))[0]);
console.log(`send: ${t.tx_total(tx)} parts, slowest block ${prep.toFixed(0)} ms, slowest frame ${frame.toFixed(1)} ms, memory ${(t.memory.buffer.byteLength / 1e6).toFixed(0)} MB`);
t.dealloc(px, 700 * 700 * 4);

// The packet stream itself, without drawing it.
const r = await load();
const rs = r.rs_new();
const q = r.alloc(182 * 72);
const out = t.alloc(182 * 72);
let worst = 0, got = 0, total = 0;
const start = performance.now();
while (!r.rs_get(rs, 4)) {
  t.tx_packets(tx, out, 72);
  let k = 0;
  const src = new Uint8Array(t.memory.buffer, out, 182 * 72);
  const dst = new Uint8Array(r.memory.buffer, q, 182 * 72);
  for (let i = 0; i < 72; i++) if (Math.random() > 0.2 || i === 0) dst.set(src.subarray(i * 182, i * 182 + 182), 182 * k++);
  const [d] = most(() => r.rs_push(rs, q, k));
  worst = Math.max(worst, d);
  got += k - 1;
  total += 71;
}
const [asm, at] = most(() => r.rs_take(rs));
const same = Buffer.compare(new Uint8Array(r.memory.buffer, at, n), data) === 0;
console.log(`receive: ${got} parts used for ${r.rs_get(rs, 2)} (${((got / r.rs_get(rs, 2) - 1) * 100).toFixed(2)}% extra), slowest push ${worst.toFixed(0)} ms, all ${((performance.now() - start) / 1000).toFixed(1)} s, assemble ${asm.toFixed(0)} ms, memory ${(r.memory.buffer.byteLength / 1e6).toFixed(0)} MB`);
console.log(same ? 'same' : 'DIFFERENT');
process.exit(same ? 0 : 1);
