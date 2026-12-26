// Sends messages past simulated cameras and checks what arrives.
// node tests/glow.mjs [frames per case] [scene] [seed] [setting]
import { spawn } from 'node:child_process';
import os from 'node:os';
import { Eye, Listener, RATES, READINGS, colour, frame, split } from '../web/glow.js';
import { Assembler } from '../web/tone.js';
import { H, SCENES, W, film } from './camera.mjs';
import { rng } from './motor.mjs';

const count = +(process.argv[2] ?? 2);
const only = process.argv[3];
const seed = +(process.argv[4] ?? 3);
const rates = RATES.filter((r) => !process.argv[5] || r.name.startsWith(process.argv[5]));
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.log('FAILED', what); } };
const linear = (c) => c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));

// Scenes each setting has to cope with. Only a flashlight carries across a street.
const need = {
  Flashlight: ['face', 'desk', 'across', 'wall', 'dark', 'street'],
  Screen: ['face', 'desk', 'across', 'wall', 'dark'],
  'Fast screen': ['face', 'desk'],
};

function scene(name) {
  for (const rate of rates) {
    const r = rng(seed * 7);
    const msg = new TextEncoder().encode('The quick brown fox jumps over the lazy dog. '.repeat(9)).slice(0, count * rate.chunk - 5);
    const m = split(msg, rate);
    const all = Array.from({ length: count }, (_, i) => frame(m, i, rate)).flat();
    // Screens change on a refresh. Flashlights lag, and never by the same amount.
    const turns = all.map((_, i) => 1 + i * rate.each + (rate.torch ? 0.03 + 0.025 * r() : 0.008 * r()));
    const shown = all.map((s) => (rate.torch ? [s[0], s[0], s[0] * 0.9] : linear(colour(s))));
    let at = 0;
    const light = (t) => {
      while (at < turns.length - 1 && turns[at + 1] <= t) at++;
      while (at > 0 && turns[at] > t) at--;
      return t < turns[0] || t > turns[at] + 2 * rate.each ? [0, 0, 0] : shown[at];
    };
    const eye = new Eye();
    const ears = Array.from({ length: READINGS }, () => new Listener());
    const whole = new Assembler();
    const got = new Set();
    let text = null;
    let busy = 0;
    const seconds = 2 + all.length * rate.each + 1;
    film(light, seconds, SCENES[name], seed, (t, px) => {
      const t0 = performance.now();
      eye.push(px, W, H).forEach((rgb, i) => {
        for (const f of ears[i].push(t, rgb)) {
          if (f.session === m.session && f.rate === rate.name) got.add(f.seq); else check(false, `false frame at ${rate.name} in ${name}`);
          text ??= whole.add(f);
        }
      });
      busy += performance.now() - t0;
    });
    const share = got.size / count;
    console.log(`${rate.name.padEnd(11)} ${name.padEnd(7)} ${got.size}/${count} frames, ${(rate.chunk / rate.time * share).toFixed(2)} B/s, cpu ${(busy / seconds / 10).toFixed(0)}%`);
    if (need[rate.name].includes(name)) check(share === 1 && text && Buffer.compare(text, msg) === 0, `${rate.name} in ${name}`);
  }
}

if (only) scene(only);
else {
  const names = Object.keys(SCENES);
  await Promise.all(Array.from({ length: os.cpus().length }, async () => {
    for (let name; (name = names.shift());) {
      const p = spawn(process.execPath, [import.meta.filename, count, name, seed], { stdio: 'inherit' });
      if (await new Promise((r) => p.on('exit', r))) bad++;
    }
  }));
  // WCAG 2.3.1: no flash of 10% or more in brightness, and no saturated red.
  const levels = [0, 1 / 3, 2 / 3, 1];
  const shown = levels.flatMap((u) => levels.map((v) => linear(colour([u, v]))));
  const bright = shown.map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b);
  const red = Math.max(...shown.map(([r, g, b]) => r / (r + g + b)));
  const swing = Math.max(...bright) - Math.min(...bright);
  console.log(`Screen brightness changes by ${(swing * 100).toFixed(1)}%, most red ${red.toFixed(2)}`);
  check(swing < 0.02 && red < 0.8, 'the screen stays under the flash limits');
}
process.exit(bad ? 1 : 0);
