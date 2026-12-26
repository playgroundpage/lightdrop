// The light link: bytes to a glowing screen or a blinking flashlight, and back
// through a camera. Pure functions, no page.
//
// A flashlight is on or off. A screen changes colour but keeps its brightness:
// red and blue carry the data and green makes up the difference. Steady
// brightness is what keeps it under the flash limits of WCAG 2.3.1.
//
// The camera needs no aim or focus, only some of the light. Each frame opens with
// a fixed run, then carries `session, chunks, seq, data, crc16` through the
// convolutional code of the sound link. Known symbols along the way let the
// receiver learn how this camera shows each colour.

import { crc16 } from './buzz.js';
import { dataFor, decode, encode, order, split as cut } from './tone.js';

export const MAX_CHUNKS = 100;
const HEAD = 3;
const CRC = 2;
const SYNC_U = [1, 1, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 0];
const SYNC_V = [0, 1, 1, 1, 1, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0];
const SYNC = SYNC_U.length;

/** `each`: seconds per symbol. `axes`: values per symbol. `depth`: bits per value. */
export const RATES = [
  { name: 'Flashlight', torch: true, chunk: 20, each: 1 / 8, axes: 1, depth: 1, pilot: 13 },
  { name: 'Screen', chunk: 20, each: 1 / 10, axes: 2, depth: 1, pilot: 9 },
  { name: 'Fast screen', chunk: 32, each: 1 / 15, axes: 2, depth: 2, pilot: 9 },
];
for (const r of RATES) {
  r.coded = 2 * ((HEAD + r.chunk + CRC) * 8 + 8);
  // Of every six coded bits, four are sent.
  r.kept = Array.from({ length: r.coded }, (_, i) => i).filter((i) => i % 6 !== 3 && i % 6 !== 4);
  const data = Math.ceil(r.kept.length / (r.axes * r.depth));
  r.plan = Array(SYNC).fill('sync');
  for (let n = 0; n < data;) {
    if ((r.plan.length - SYNC + 1) % r.pilot === 0) r.plan.push('pilot');
    else { r.plan.push('data'); n++; }
  }
  r.symbols = r.plan.length;
  r.time = r.symbols * r.each;
}

export function split(bytes, rate) {
  const m = cut(bytes, rate);
  return { chunks: m.chunks, session: m.session & 255 };
}

/** Values of the symbols the receiver knows in advance. */
const known = (rate, i) => (i < SYNC
  ? [SYNC_U[i], SYNC_V[i]]
  : [Math.imul(i, 0x9e3779b1) >>> 31, Math.imul(i, 0x85ebca6b) >>> 31]).slice(0, rate.axes);

/** Frame `seq` as one or two values from 0 to 1 for each symbol. */
export function frame(message, seq, rate) {
  const f = new Uint8Array(HEAD + rate.chunk + CRC);
  f.set([message.session, message.chunks.length, seq]);
  f.set(dataFor(message, seq), HEAD);
  const c = crc16(f.subarray(0, -CRC));
  f.set([c >> 8, c & 255], f.length - CRC);
  const all = encode(f, rate.coded);
  const spread = order(rate.coded);
  const mix = order(rate.kept.length);
  const bits = new Uint8Array(rate.kept.length);
  rate.kept.forEach((k, j) => { bits[mix[j]] = all[spread[k]]; });
  let b = 0;
  const value = () => {
    if (rate.depth === 1) return bits[b++] ?? 0;
    const outer = bits[b++] ?? 0;
    const inner = bits[b++] ?? 0;
    return (outer ? 3 - inner : inner) / 3;
  };
  return rate.plan.map((what, i) => (what === 'data' ? Array.from({ length: rate.axes }, value) : known(rate, i)));
}

// ---- Colour --------------------------------------------------------------------

const BRIGHT = 0.25; // relative luminance of every colour shown
const RED = 0.55; // most red in linear light. More would count as saturated red.
const bend = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** Screen colour for a symbol: red from `u`, blue from `v`, green to balance. */
export function colour([u, v]) {
  const r = RED * u;
  const b = v;
  const g = (BRIGHT - 0.2126 * r - 0.0722 * b) / 0.7152;
  return [r, g, b].map((x) => Math.round(255 * bend(x)));
}

// ---- Seeing --------------------------------------------------------------------

const COLS = 40;
const ROWS = 30;

export const READINGS = 4;
/** Boils a camera picture down to a few candidate readings of the light:
    everything, the parts that change, the spot that changes most, and the
    brightest point near it. */
export class Eye {
  constructor() {
    this.act = new Float32Array(COLS * ROWS);
    this.old = null;
    /** Where the light seems to be, 0 to 1 each way. */
    this.spot = null;
  }

  push(px, w, h) {
    const n = COLS * ROWS;
    const cell = new Float32Array(n * 3);
    const count = new Float32Array(n);
    const top = new Float32Array(n); // the brightest pixel in each cell
    const where = new Int32Array(n);
    for (let y = 0, i = 0; y < h; y++) {
      const row = Math.floor(y * ROWS / h) * COLS;
      for (let x = 0; x < w; x++, i += 4) {
        const c = row + Math.floor(x * COLS / w);
        cell[3 * c] += px[i];
        cell[3 * c + 1] += px[i + 1];
        cell[3 * c + 2] += px[i + 2];
        count[c]++;
        const sum = px[i] + px[i + 1] + px[i + 2];
        if (sum > top[c]) { top[c] = sum; where[c] = i; }
      }
    }
    const mean = [0, 0, 0];
    for (let c = 0; c < n; c++) for (let k = 0; k < 3; k++) {
      cell[3 * c + k] /= count[c] || 1;
      mean[k] += cell[3 * c + k] / n;
    }
    const { act, old } = this;
    if (old) for (let c = 0; c < n; c++) {
      const d = Math.abs(cell[3 * c] - old[3 * c]) + Math.abs(cell[3 * c + 1] - old[3 * c + 1]) + Math.abs(cell[3 * c + 2] - old[3 * c + 2]);
      act[c] += (d - act[c]) * 0.04;
    }
    this.old = cell;
    const calm = Float32Array.from(act).sort()[n >> 1];
    const parts = [0, 0, 0];
    let total = 1e-9;
    let best = 0;
    let at = this.top ?? 0;
    for (let c = 0; c < n; c++) {
      const a = Math.max(0, act[c] - 1.5 * calm - 0.2) ** 2;
      total += a;
      for (let k = 0; k < 3; k++) parts[k] += a * cell[3 * c + k];
      // Stay on a spot unless another is clearly better.
      const s = act[c] * (c === this.top ? 1.4 : 1);
      if (s > best) { best = s; at = c; }
    }
    this.top = at;
    const cx = Math.min(COLS - 2, Math.max(1, at % COLS));
    const cy = Math.min(ROWS - 2, Math.max(1, Math.floor(at / COLS)));
    const spot = [0, 0, 0];
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) for (let k = 0; k < 3; k++) spot[k] += cell[3 * ((cy + y) * COLS + cx + x) + k] / 9;
    // A far light is a dot smaller than a cell, wandering between cells. Follow
    // the brightest pixel around.
    let c = cy * COLS + cx;
    for (let y = Math.max(0, cy - 3); y <= Math.min(ROWS - 1, cy + 3); y++) for (let x = Math.max(0, cx - 3); x <= Math.min(COLS - 1, cx + 3); x++) {
      if (top[y * COLS + x] > top[c]) c = y * COLS + x;
    }
    const peak = [0, 1, 2].map((k) => px[where[c] + k]);
    this.spot = best > 3 * calm + 1 ? [(cx + 0.5) / COLS, (cy + 0.5) / ROWS] : null;
    return [mean, total > 1e-6 ? parts.map((v) => v / total) : mean, spot, peak];
  }
}

/** Solves A x = b for several b at once. A is symmetric and positive. */
function solve(A, B, n, m) {
  for (let i = 0; i < n; i++) {
    const p = A[i * n + i];
    for (let j = i + 1; j < n; j++) {
      const f = A[j * n + i] / p;
      if (!f) continue;
      for (let k = i; k < n; k++) A[j * n + k] -= f * A[i * n + k];
      for (let k = 0; k < m; k++) B[j * m + k] -= f * B[i * m + k];
    }
  }
  for (let i = n - 1; i >= 0; i--) for (let k = 0; k < m; k++) {
    let v = B[i * m + k];
    for (let j = i + 1; j < n; j++) v -= A[i * n + j] * B[j * m + k];
    B[i * m + k] = v / A[i * n + i];
  }
  return B;
}

const FOUND = 0.55; // share of the change that the opening run must explain
const KEEP = 100; // seconds
const LAGS = [-2, -1, 0, 1, 2]; // half symbols around each one

/** Finds and reads frames in one reading of the light. */
export class Listener {
  constructor() {
    this.t = [];
    this.v = [];
    this.tracks = RATES.map((r) => ({ r, next: null, best: null, wait: [], from: 0 }));
    /** How well the last opening run matched, 0 to 1. For a meter. */
    this.level = 0;
    this.heard = -1e9;
  }

  /** `t` in seconds, `rgb` 0 to 255. Returns the frames found, usually none. */
  push(t, rgb) {
    if (this.t.length && t <= this.t[this.t.length - 1]) return [];
    this.t.push(t);
    this.v.push(rgb.map((x) => 255 * (x / 255) ** 2.2)); // undo the camera's curve
    if (this.t[0] < t - KEEP - 10) {
      const cut = this.t.findIndex((x) => x > t - KEEP);
      this.t.splice(0, cut);
      this.v.splice(0, cut);
    }
    const found = [];
    for (const k of this.tracks) {
      const { r } = k;
      k.next ??= t;
      const step = r.each / 6;
      for (; k.next + SYNC * r.each < t; k.next += step) {
        const score = this.match(r, k.next);
        if (k.best && k.next - k.best.at > r.each * 0.9) { k.wait.push(k.best); k.best = null; }
        if (score > FOUND && (!k.best || score > k.best.score)) k.best = { at: k.next, score };
      }
      k.wait = k.wait.filter(({ at, score }) => {
        if (at < k.from) return false;
        if (at + r.time + 1.1 * r.each > t) return true;
        const f = this.read(r, at);
        if (f) {
          found.push(f);
          k.from = at + r.time - r.each;
          this.level = Math.min(1, (score - 0.4) / 0.55);
          this.heard = t;
        }
        return false;
      });
      if (k.best && k.best.score > 0.75 && t - this.heard > 5) { this.level = (k.best.score - 0.4) / 0.6; this.heard = t; }
    }
    if (t - this.heard > 60) this.level = 0;
    return found;
  }

  /** The reading at time `t`, between the two nearest pictures. */
  at(t) {
    let a = 0;
    let b = this.t.length - 1;
    if (t <= this.t[a]) return this.v[a];
    if (t >= this.t[b]) return this.v[b];
    while (b - a > 1) { const m = (a + b) >> 1; if (this.t[m] <= t) a = m; else b = m; }
    const f = (t - this.t[a]) / (this.t[b] - this.t[a]);
    return this.v[a].map((x, k) => x + f * (this.v[b][k] - x));
  }

  /** Share of the change since `at` that the opening run explains. */
  match(r, at) {
    let part = 0;
    let all = 1e-3;
    const x = Array.from({ length: SYNC }, (_, i) => this.at(at + (i + 0.5) * r.each));
    for (let c = 0; c < 3; c++) {
      // Take out a slow drift, then see how much each run explains.
      let m = 0;
      let d = 0;
      for (let i = 0; i < SYNC; i++) { m += x[i][c] / SYNC; d += x[i][c] * (i - 7.5) / 340; }
      let pu = 0;
      let pv = 0;
      for (let i = 0; i < SYNC; i++) {
        const y = x[i][c] - m - d * (i - 7.5);
        pu += y * (SYNC_U[i] ? 1 : -1);
        pv += y * (SYNC_V[i] ? 1 : -1);
        all += y * y;
      }
      part += (pu * pu + (r.axes > 1 ? pv * pv : 0)) / SYNC;
    }
    return part / all;
  }

  read(r, at) {
    const n = r.symbols;
    // Readings around each symbol, and squares of the middle one.
    const p = LAGS.length * 3 + 3 + 1;
    const X = new Float64Array(n * p);
    for (let s = 0; s < n; s++) {
      let q = s * p;
      LAGS.forEach((l) => { for (const v of this.at(at + (s + 0.5 + l / 2) * r.each)) X[q++] = v; });
      for (let c = 0; c < 3; c++) X[q++] = X[s * p + 6 + c];
      X[q] = 1;
    }
    for (let f = 0; f < p - 1; f++) {
      let m = 0;
      let d = 0;
      for (let s = 0; s < n; s++) m += X[s * p + f] / n;
      for (let s = 0; s < n; s++) d += (X[s * p + f] - m) ** 2 / n;
      // Never blow up a channel that hardly changes.
      const k = 1 / Math.max(Math.sqrt(d), 0.15);
      const square = f >= LAGS.length * 3;
      for (let s = 0; s < n; s++) { const v = (X[s * p + f] - m) * k; X[s * p + f] = square ? (v * v - 1) * 0.5 : v; }
    }
    const want = new Float64Array(n * r.axes);
    const sure = new Float32Array(n);
    for (let s = 0; s < n; s++) if (r.plan[s] !== 'data') { known(r, s).forEach((v, a) => { want[s * r.axes + a] = 2 * v - 1; }); sure[s] = 1; }
    // Learn from the known symbols, guess the rest, then learn from all of them.
    for (let pass = 0; pass < 5; pass++) {
      const got = this.fit(r, X, p, want, sure, pass);
      const f = this.check(r, got);
      if (f) return f;
      for (let s = 0; s < n; s++) {
        if (r.plan[s] !== 'data') continue;
        sure[s] = 0.6;
        for (let a = 0; a < r.axes; a++) {
          const v = got[s * r.axes + a];
          const top = 2 ** r.depth - 1;
          want[s * r.axes + a] = Math.max(0, Math.min(top, Math.round((v + 1) / 2 * top))) / top * 2 - 1;
        }
      }
    }
    return null;
  }

  /** Values from -1 to 1. Later passes follow slow changes along the frame. */
  fit(r, X, p, want, sure, pass) {
    const n = r.symbols;
    const m = r.axes;
    const out = new Float64Array(n * m);
    const block = pass < 2 ? n : 16;
    const use = pass ? p : p - 4; // squares only once there is enough to learn from
    const ridge = pass ? 0.3 : 1;
    for (let from = 0; from < n; from += block) {
      const A = new Float64Array(p * p);
      const B = new Float64Array(p * m);
      const mid = from + block / 2;
      for (let s = 0; s < n; s++) {
        const w = sure[s] * (block === n ? 1 : Math.max(0.02, 1 - Math.abs(s - mid) / 45));
        if (!w) continue;
        for (let i = 0; i < p; i++) {
          const x = X[s * p + i] * w;
          for (let j = 0; j < p; j++) A[i * p + j] += x * X[s * p + j];
          for (let k = 0; k < m; k++) B[i * m + k] += x * want[s * m + k];
        }
      }
      for (let i = 0; i < p; i++) A[i * p + i] += i >= use && i < p - 1 ? 1e9 : i === p - 1 ? 1e-3 : ridge;
      const W = solve(A, B, p, m);
      for (let s = from; s < Math.min(n, from + block); s++) for (let k = 0; k < m; k++) {
        let v = 0;
        for (let i = 0; i < p; i++) v += X[s * p + i] * W[i * m + k];
        out[s * m + k] = v;
      }
    }
    return out;
  }

  check(r, got) {
    const top = 2 ** r.depth - 1;
    // How far values fall from the levels they should have, for each axis.
    const noise = Array.from({ length: r.axes }, (_, a) => {
      let e = 0;
      for (let s = 0; s < r.symbols; s++) {
        const v = (got[s * r.axes + a] + 1) / 2 * top;
        e += (v - Math.max(0, Math.min(top, Math.round(v)))) ** 2;
      }
      return e / r.symbols + 1e-3;
    });
    const heard = new Float32Array(r.kept.length);
    let b = 0;
    for (let s = 0; s < r.symbols; s++) {
      if (r.plan[s] !== 'data') continue;
      for (let a = 0; a < r.axes; a++) {
        const v = got[s * r.axes + a] / noise[a];
        if (b < heard.length) heard[b++] = -v;
        if (r.depth > 1 && b < heard.length) heard[b++] = Math.abs(v) - 2 / 3 / noise[a];
      }
    }
    const soft = new Float32Array(r.coded);
    const spread = order(r.coded);
    const mix = order(r.kept.length);
    r.kept.forEach((k, j) => { soft[spread[k]] = heard[mix[j]]; });
    const bytes = decode(soft, r.coded);
    const end = bytes.length - CRC;
    if ((bytes[end] << 8 | bytes[end + 1]) !== crc16(bytes.subarray(0, end))) return null;
    const [session, chunks, seq] = bytes;
    if (!chunks || chunks > MAX_CHUNKS) return null;
    return { rate: r.name, session, chunks, seq, data: bytes.slice(HEAD, end) };
  }
}
