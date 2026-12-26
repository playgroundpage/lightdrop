// Sends messages through simulated rooms and checks what arrives.
// node tests/tone.mjs [frames per case] [room] [seed] [setting]
import { spawn } from 'node:child_process';
import os from 'node:os';
import { Assembler, BANDS, Listener, RATES, Tuner, dataFor, frame, split } from '../web/tone.js';
import * as melody from '../web/melody.js';
import { LOUD, ROOMS, play } from './room.mjs';
import { rng } from './motor.mjs';

const count = +(process.argv[2] ?? 4);
const only = process.argv[3];
const seed = +(process.argv[4] ?? 3);
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.log('FAILED', what); } };
const same = (a, b) => !!a && Buffer.compare(a, b) === 0;

export function listen(sound, sr) {
  // Both bands at once, as the page does.
  const bands = Object.keys(BANDS).map((b) => { const tuner = new Tuner(sr, b); return { tuner, listener: b === 'music' ? new melody.Listener(tuner.rate) : new Listener(tuner.rate, b) }; });
  const out = [];
  const t = performance.now();
  for (let i = 0; i < sound.length; i += 4800) for (const { tuner, listener } of bands) out.push(...listener.push(tuner.push(sound.subarray(i, i + 4800))));
  for (const { listener } of bands) out.push(...listener.push(new Array(12_000).fill(0)));
  out.load = (performance.now() - t) / (sound.length / sr * 1000);
  return out;
}

export function speak(bytes, rate, frames, sr) {
  const m = split(bytes, rate);
  const make = rate.band === 'music' ? melody.frame : frame;
  const parts = Array.from({ length: frames }, (_, i) => make(m, i, rate, sr));
  const each = rate.time * sr;
  const x = new Float32Array(Math.ceil(frames * each + sr));
  parts.forEach((p, i) => p.forEach((v, j) => { x[Math.round(i * each) + j] += v; }));
  // Quiet data plays under a tune.
  if (rate.soft) { const song = melody.song(sr); for (let i = 0; i < x.length; i++) x[i] += song[i % song.length]; }
  return x;
}

if (!only) {
  // Any large enough set of frames rebuilds the message.
  const r = rng(5);
  for (const n of [0, 1, 19, 20, 300, 20_000]) {
    const msg = Uint8Array.from({ length: n }, () => r() * 256);
    const m = split(msg, RATES[0]);
    for (const lost of [0, 0.4, 1]) {
      const whole = new Assembler();
      let out = null;
      let used = 0;
      for (let seq = 0; !out && seq < 4000; seq++) {
        if (seq < m.chunks.length && r() < lost) continue;
        out = whole.add({ session: m.session, chunks: m.chunks.length, seq, data: dataFor(m, seq) });
        used++;
      }
      check(same(out, msg) && used < m.chunks.length + 4, `${n} bytes, ${lost} lost`);
    }
  }
}

// Which rooms each setting has to cope with, and the share of frames needed.
const need = {
  'music Far': { close: 0.9, table: 0.9, room: 0.9, walk: 0.9, hall: 0.9, edge: 0.6 },
  'heard Room': { close: 0.9, table: 0.9, room: 0.9 },
  'heard Near': { close: 0.9, table: 0.6 },
  'silent Far': { close: 0.9, table: 0.9, room: 0.9, walk: 0.9, hall: 0.9, edge: 0.6 },
  'silent Room': { close: 0.9, table: 0.9, room: 0.9, walk: 0.6 },
  'silent Near': { close: 0.9 },
};
function room(name) {
  for (const rate of RATES) {
    const m = (rate.band === 'silent' ? ROOMS : LOUD)[name];
    if (!m || (process.argv[5] && !rate.id.startsWith(process.argv[5]))) continue;
    const sr = name === 'table' ? 44_100 : 48_000;
    const msg = new TextEncoder().encode('The quick brown fox. '.repeat(400)).slice(0, count * rate.chunk - 5);
    const heard = listen(play(speak(msg, rate, count, sr), m, sr, seed), sr);
    const whole = new Assembler();
    let text = null;
    for (const f of heard) text ??= whole.add(f);
    const share = heard.length / count;
    console.log(`${rate.id.padEnd(11)} ${name.padEnd(6)} ${heard.length}/${count} frames, ${(rate.chunk / rate.time * share).toFixed(1)} B/s, cpu ${(heard.load * 100).toFixed(0)}%`);
    if (need[rate.id][name]) check(share >= need[rate.id][name], `${rate.id} in ${name}`);
    if (share === 1) check(same(text, msg), `message at ${rate.id} in ${name}`);
  }
}

if (only) room(only);
else {
  // Each room in its own process, as many at once as there are processors.
  const names = Object.keys({ ...ROOMS, ...LOUD });
  await Promise.all(Array.from({ length: os.cpus().length }, async () => {
    for (let name; (name = names.shift());) {
      const p = spawn(process.execPath, [import.meta.filename, count, name, seed], { stdio: 'inherit' });
      if (await new Promise((r) => p.on('exit', r))) bad++;
    }
  }));
}

if (!only) {
  // Nothing may leak where people hear it.
  for (const rate of RATES.filter((r) => r.band === 'silent')) {
    const x = speak(new Uint8Array(20), rate, 1, 48_000);
    let low = 0;
    let all = 0;
    const n = 4096;
    for (let at = 0; at + n < x.length; at += n * 4) for (let f = 200; f < 23_000; f += 97) {
      let a = 0;
      let b = 0;
      for (let i = 0; i < n; i++) { const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / n) + 0.08 * Math.cos(4 * Math.PI * i / n); a += w * x[at + i] * Math.cos(2 * Math.PI * f * i / 48_000); b += w * x[at + i] * Math.sin(2 * Math.PI * f * i / 48_000); }
      all += a * a + b * b;
      if (f < 16_500) low += a * a + b * b;
    }
    const db = 10 * Math.log10(low / all);
    console.log(`${rate.id.padEnd(11)} below 16.5 kHz: ${db.toFixed(0)} dB`);
    check(db < -55, `${rate.id} stays inaudible`);
  }
  // Silence and hiss must not turn into messages.
  const r = rng(9);
  check(listen(Float32Array.from({ length: 48_000 * 20 }, () => r.gauss() * 0.05), 48_000).length === 0, 'noise alone');
}
process.exit(bad ? 1 : 0);
