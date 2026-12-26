// Sends messages through simulated motors and checks what arrives.
// node tests/buzz.mjs [frames per case] [motor] [seed]
import { Assembler, Bands, CHUNK, Listener, PAUSE, RATES, frame, frameTime, interpolate, split } from '../web/buzz.js';
import { MOTORS, hear, rng } from './motor.mjs';

const N = +(process.argv[2] ?? 6);
const SR = 48000;
const only = process.argv[3];
const seed = +(process.argv[4] ?? 3);
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.log('FAILED', what); } };

// Any large enough set of frames rebuilds the message, even with a false one.
{
  const r = rng(5);
  for (const n of [0, 1, 4, 5, 6, 90, 1000]) {
    const msg = Uint8Array.from({ length: n }, () => r() * 256);
    const chunks = split(msg);
    const points = chunks.map((c, i) => [i, c]);
    const seqs = Array.from({ length: 256 }, (_, i) => i).sort(() => r() - 0.5).slice(0, chunks.length + 1);
    for (const lie of [false, true]) {
      const whole = new Assembler();
      let out = null;
      if (lie) whole.add({ seq: seqs[0], chunks: chunks.length, data: new Uint8Array(CHUNK).fill(7) });
      for (const seq of seqs.slice(1)) out ??= whole.add({ seq, chunks: chunks.length, data: interpolate(points, seq) });
      if (lie && !out) out = whole.add({ seq: seqs[0], chunks: chunks.length, data: interpolate(points, seqs[0]) });
      check(out && Buffer.compare(out, msg) === 0, `${n} bytes${lie ? ' with a false frame' : ''}`);
    }
  }
}

const pulses = (chunks, rate, count) => {
  const out = [];
  let t = 700;
  for (let s = 0; s < count; s++) {
    out.push([t, rate.on]);
    for (const g of frame(chunks, s, rate)) { t += g; out.push([t, rate.on]); }
    t += rate.on + PAUSE;
  }
  return out;
};

const min = { Slow: { modern: 0.9, average: 0.9, old: 0.6, noisy: 0.6 }, Normal: { modern: 0.9, average: 0.8 } };
for (const rate of RATES) {
  for (const [name, m] of Object.entries(MOTORS)) {
    if (only && only !== name) continue;
    const msg = new TextEncoder().encode('https://example.com/a?b=c'.repeat(9)).slice(0, N * 4);
    const chunks = split(msg);
    const sound = hear(pulses(chunks, rate, N), m, SR, seed);
    const bands = new Bands(SR);
    const listener = new Listener(bands.hopMs);
    const whole = new Assembler();
    let got = 0, wrong = 0, text = null;
    const t0 = performance.now();
    for (let i = 0; i < sound.length; i += 128) {
      bands.push(sound.subarray(i, i + 128), (v) => {
        for (const f of listener.push(v)) {
          if (f.chunks === chunks.length) got++; else wrong++;
          text ??= whole.add(f);
        }
      });
    }
    const load = (performance.now() - t0) / (sound.length / SR * 1000);
    const share = got / N;
    console.log(`${rate.name.padEnd(6)} ${name.padEnd(8)} ${got}/${N} frames, ${wrong} false, ${(CHUNK * 1000 / frameTime(rate) * share).toFixed(2)} B/s, cpu ${(load * 100).toFixed(1)}%`);
    if (min[rate.name]?.[name] !== undefined) {
      check(share >= min[rate.name][name], `${rate.name} on ${name}`);
      check(text && Buffer.compare(text, msg) === 0, `message at ${rate.name} on ${name}`);
    }
    check(wrong === 0, 'false frames');
  }
}
process.exit(bad ? 1 : 0);
