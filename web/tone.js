// The sound link: bytes to sound and back, near 19 kHz where most people hear
// nothing, or at 1.7 to 5.8 kHz where they do. Pure functions, no page.
//
// Each frame opens with a sweep, which stays easy to find far below the noise,
// then carries `session, chunks, seq, data, crc24` through a convolutional code.
//
//   Far, Room   One or a few tones at a time, picked from a grid. Only which tone
//               is loudest matters, so echo and movement do little harm.
//   Near        Many tones at once, each carrying two bits in its change of phase.
//
// Frames past the last chunk are random combinations of all chunks. Any `chunks`
// frames, give or take one, rebuild the message.

import { crc16 } from './buzz.js';

/** `least`: samples a second a device needs to carry the band. `low`, `high`: the
    edges of what is sent. `pass`: how far from the centre the receiver listens. */
export const BANDS = {
  music: { center: 1750, low: 100, high: 9000, pass: 2400, speed: 6000, least: 16_000 },
  heard: { center: 3750, low: 1650, high: 5850, pass: 3500, speed: 8000, least: 16_000 },
  silent: { center: 18_750, low: 17_150, high: 20_300, pass: 2000, speed: 6000, least: 44_100 },
};
const HEAD = 6;
const CRC = 3;
const TAIL = 8; // zero bits that close the code
export const MAX_CHUNKS = 1000;

/** `use`: seconds measured per symbol. `guard`: seconds left for echo first. */
export const RATES = [
  // A tune made of the message itself. See melody.js.
  { band: 'music', name: 'Far', chunk: 20, each: 0.15, lead: 8, groups: 2, tones: 8 },
  // Rain under a tune: many quiet tones at once, above the notes.
  { band: 'heard', name: 'Room', chunk: 64, sweep: 0.12, use: 1 / 23.4375, guard: 0.01, carriers: 164, low: 1800, up: false, copies: 8, soft: 0.3 },
  { band: 'heard', name: 'Near', chunk: 256, sweep: 0.06, use: 1 / 46.875, guard: 0.0053, carriers: 84, low: 1800, up: true, soft: 0.3 },
  { band: 'silent', name: 'Far', chunk: 24, sweep: 0.25, use: 1 / 12, guard: 0.004, groups: 1, tones: 128, low: 17_700, up: true },
  { band: 'silent', name: 'Room', chunk: 48, sweep: 0.12, use: 1 / 31.25, guard: 0.004, groups: 2, tones: 32, low: 17_640, up: false },
  { band: 'silent', name: 'Near', chunk: 128, sweep: 0.043, use: 1 / 93.75, guard: 0.0027, carriers: 25, low: 17_640, up: true },
];
for (const r of RATES) {
  r.space = 1 / r.use;
  r.count = r.carriers ?? r.groups * r.tones;
  r.bits = r.carriers ? 2 * r.carriers : r.groups * Math.log2(r.tones); // per symbol
  r.coded = 2 * ((HEAD + r.chunk + CRC) * 8 + TAIL);
  r.id = `${r.band} ${r.name}`;
  if (r.thin) r.kept = thin(r.coded);
  r.symbols = Math.ceil((r.kept?.length ?? r.coded) * (r.copies ?? 1) / r.bits) + (r.carriers ? 1 : 0);
  if (r.each) {
    // Whole bars of eight notes, so the next frame starts on the beat.
    r.steps = Math.ceil((r.lead + r.symbols) / 8) * 8;
    r.time = r.steps * r.each;
    continue;
  }
  r.gap = 0.006;
  r.pause = r.soft ? 0.004 : 0.02;
  r.body = r.symbols * (r.use + r.guard);
  r.time = r.sweep + r.gap + r.body + r.pause;
  r.high = r.low + (r.count - 1) * r.space;
}

// ---- Numbers -------------------------------------------------------------------

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function crc(bytes, width, poly, init) {
  let c = init;
  const top = 1 << (width - 1);
  const all = width === 32 ? -1 : (1 << width) - 1;
  for (const b of bytes) for (let k = 7; k >= 0; k--) c = ((c << 1) ^ (((c & top) !== 0) !== ((b >> k & 1) !== 0) ? poly : 0)) & all;
  return c >>> 0;
}
const crc24 = (b) => crc(b, 24, 0x864cfb, 0xb704ce);
const crc32 = (b) => crc(b, 32, 0x04c11db7, -1);

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}

/** to += c * from, over GF(256). */
function addTimes(to, from, c, start = 0) {
  if (!c) return;
  const l = LOG[c];
  for (let i = start; i < to.length; i++) if (from[i]) to[i] ^= EXP[LOG[from[i]] + l];
}

function weights(seq, n, session) {
  const r = random(seq * 65_537 + session);
  return Uint8Array.from({ length: n }, () => r() & 255);
}

// ---- Message -------------------------------------------------------------------

/** Cuts `bytes` into chunks for `rate`, with padding and a check added. */
export function split(bytes, rate) {
  const size = rate.chunk;
  const pad = (size - ((bytes.length + 5) % size)) % size;
  const all = new Uint8Array(bytes.length + 5 + pad);
  all[0] = pad;
  all.set(bytes, 1);
  new DataView(all.buffer).setUint32(all.length - 4, crc32(all.subarray(0, all.length - 4)));
  const chunks = Array.from({ length: all.length / size }, (_, i) => all.subarray(i * size, (i + 1) * size));
  return { chunks, session: crc16(all) };
}

export const chunksFor = (length, rate) => Math.ceil((length + 5) / rate.chunk);

export function dataFor({ chunks, session }, seq) {
  if (seq < chunks.length) return chunks[seq];
  const out = new Uint8Array(chunks[0].length);
  weights(seq, chunks.length, session).forEach((w, i) => addTimes(out, chunks[i], w));
  return out;
}

/** Collects frames until the message is whole. */
export class Assembler {
  have = 0;
  chunks = 0;

  /** Returns the message bytes when complete, else null. */
  add({ session, chunks, seq, data }) {
    if (session !== this.session || chunks !== this.chunks || data.length !== this.size) {
      Object.assign(this, { session, chunks, size: data.length, have: 0, rows: new Array(chunks) });
    }
    if (this.have === chunks) return null;
    // One equation: weights, then the data they give. Clear what is known.
    const row = new Uint8Array(chunks + data.length);
    if (seq < chunks) row[seq] = 1;
    else row.set(weights(seq, chunks, session));
    row.set(data, chunks);
    let at = 0;
    for (; at < chunks; at++) {
      if (!row[at]) continue;
      if (!this.rows[at]) break;
      addTimes(row, this.rows[at], row[at], at);
    }
    if (at === chunks) return null; // nothing new
    const inv = EXP[255 - LOG[row[at]]];
    const unit = new Uint8Array(row.length);
    addTimes(unit, row, inv, at);
    this.rows[at] = unit;
    this.have++;
    return this.have === chunks ? this.finish() : null;
  }

  finish() {
    const n = this.chunks;
    const all = new Uint8Array(n * this.size);
    for (let i = n - 1; i >= 0; i--) {
      const data = this.rows[i].subarray(n);
      for (let j = i + 1; j < n; j++) addTimes(data, this.rows[j].subarray(n), this.rows[i][j]);
      all.set(data, i * this.size);
    }
    const end = all.length - 4;
    const good = new DataView(all.buffer).getUint32(end) === crc32(all.subarray(0, end)) && all[0] < this.size;
    if (!good) { this.session = -1; return null; }
    return all.slice(1, end - all[0]);
  }
}

// ---- Code ----------------------------------------------------------------------

// Rate 1/2, 256 states.
const OUT = Uint8Array.from({ length: 512 }, (_, s) => {
  const odd = (v) => { let n = 0; for (; v; v &= v - 1) n ^= 1; return n; };
  return odd(s & 0o561) << 1 | odd(s & 0o753);
});

const orders = new Map();
/** Where each coded bit goes, so a burst of noise lands on bits far apart. */
function order(n) {
  if (!orders.has(n)) {
    const r = random(n);
    const o = Uint16Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = r() % (i + 1); [o[i], o[j]] = [o[j], o[i]]; }
    orders.set(n, o);
  }
  return orders.get(n);
}

const veil = (bytes) => { const r = random(bytes.length); return bytes.map((b) => b ^ (r() & 255)); };

function encode(bytes, length) {
  const o = order(length);
  const out = new Uint8Array(length);
  let s = 0;
  let n = 0;
  const hidden = veil(bytes);
  for (let i = 0; i < bytes.length * 8 + TAIL; i++) {
    const bit = i < bytes.length * 8 ? hidden[i >> 3] >> (7 - (i & 7)) & 1 : 0;
    s = (bit << 8) | (s >> 1);
    out[o[n++]] = OUT[s] >> 1;
    out[o[n++]] = OUT[s] & 1;
  }
  return out;
}

/** Viterbi. `soft` is positive where a bit looks like 0. */
function decode(soft, coded) {
  const o = order(coded);
  const steps = coded / 2;
  let score = new Float32Array(256).fill(-1e9);
  let next = new Float32Array(256);
  score[0] = 0;
  const from = new Uint8Array(steps * 256);
  for (let t = 0; t < steps; t++) {
    const a = soft[o[2 * t]];
    const b = soft[o[2 * t + 1]];
    const gain = [a + b, a - b, b - a, -a - b];
    for (let s = 0; s < 256; s++) {
      // State s was entered with bit s>>7 from one of two states.
      const p = (s << 1) & 255;
      const full = s << 1; // nine bits: the new bit, then the old state
      const x = score[p] + gain[OUT[full]];
      const y = score[p | 1] + gain[OUT[full | 1]];
      if (x >= y) next[s] = x; else { next[s] = y; from[t * 256 + s] = 1; }
    }
    [score, next] = [next, score];
  }
  const bytes = new Uint8Array((steps - TAIL) / 8);
  let s = 0;
  for (let t = steps - 1; t >= 0; t--) {
    if (t < steps - TAIL) bytes[t >> 3] |= (s >> 7) << (7 - (t & 7));
    s = ((s << 1) & 255) | from[t * 256 + s];
  }
  return veil(bytes);
}

/** The coded bits to send when leaving out two of every six, which the code can
    mostly do without. */
export function thin(coded) {
  return Array.from({ length: coded }, (_, i) => i).filter((i) => i % 6 !== 3 && i % 6 !== 4);
}

/** Bits to send for `bytes`, in sending order. */
export function toBits(bytes, r) {
  const all = encode(bytes, r.coded);
  if (r.copies) {
    const n = r.coded;
    const to = order(n * r.copies);
    return to.reduce((out, at, i) => { out[at] = all[i % n]; return out; }, new Uint8Array(to.length));
  }
  if (!r.kept) return all;
  const from = order(r.coded);
  const to = order(r.kept.length);
  const bits = new Uint8Array(r.kept.length);
  r.kept.forEach((k, j) => { bits[to[j]] = all[from[k]]; });
  return bits;
}

/** Bytes from soft bits in sending order, positive where a bit looks like 0. */
export function fromBits(soft, r) {
  if (r.copies) {
    const sum = new Float32Array(r.coded);
    order(r.coded * r.copies).forEach((at, i) => { sum[i % r.coded] += soft[at]; });
    return decode(sum, r.coded);
  }
  if (!r.kept) return decode(soft, r.coded);
  const all = new Float32Array(r.coded); // left out means no opinion
  const from = order(r.coded);
  const to = order(r.kept.length);
  r.kept.forEach((k, j) => { all[from[k]] = soft[to[j]]; });
  return decode(all, r.coded);
}

// ---- Speaking ------------------------------------------------------------------

export function pack(session, chunks, seq, data) {
  const f = new Uint8Array(HEAD + data.length + CRC);
  const v = new DataView(f.buffer);
  v.setUint16(0, session);
  v.setUint16(2, chunks);
  v.setUint16(4, seq);
  f.set(data, HEAD);
  const c = crc24(f.subarray(0, -CRC));
  f.set([c >> 16, c >> 8 & 255, c & 255], f.length - CRC);
  return f;
}

/** Undoes `pack`. Null if anything was misread. */
export function unpack(bytes, r) {
  const v = new DataView(bytes.buffer);
  const end = bytes.length - CRC;
  if ((v.getUint16(end) << 8 | bytes[end + 2]) !== crc24(bytes.subarray(0, end))) return null;
  const chunks = v.getUint16(2);
  if (!chunks || chunks > MAX_CHUNKS) return null;
  return { rate: r.id, session: v.getUint16(0), chunks, seq: v.getUint16(4), data: bytes.slice(HEAD, end) };
}

const phases = (n) => Array.from({ length: n }, (_, i) => Math.PI * i * i / n);

function kaiser(n, beta, i) {
  const i0 = (x) => { let s = 1; let t = 1; for (let k = 1; k < 40; k++) { t *= (x / 2 / k) ** 2; s += t; } return s; };
  return i0(beta * Math.sqrt(Math.max(0, 1 - (2 * i / (n - 1) - 1) ** 2))) / i0(beta);
}

const filters = new Map();
/** Passes the band only. Without it, every change of tone is an audible tick. */
function bandFilter(band, sr) {
  const key = band + sr;
  if (!filters.has(key)) {
    const n = 2 * Math.round(sr * 0.004) + 1;
    const { low, high } = BANDS[band];
    const half = (Math.min(high, sr * 0.475) - low) / 2;
    const mid = low + half;
    filters.set(key, Float32Array.from({ length: n }, (_, i) => {
      const t = (i - (n - 1) / 2) / sr;
      const sinc = t ? Math.sin(2 * Math.PI * half * t) / (Math.PI * t) : 2 * half;
      return 2 * sinc * Math.cos(2 * Math.PI * mid * t) * kaiser(n, 8, i) / sr;
    }));
  }
  return filters.get(key);
}

/** The sound of frame `seq`, one sample a value, within -1 to 1. */
export function frame(message, seq, rate, sr) {
  const bits = toBits(pack(message.session, message.chunks.length, seq, dataFor(message, seq)), rate);
  const h = bandFilter(rate.band, sr);
  const lead = (h.length - 1) / 2;
  const x = new Float32Array(Math.ceil(rate.time * sr) + 2 * lead);
  const span = rate.high - rate.low;
  const n = Math.round(rate.sweep * sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const edge = Math.min(1, Math.min(t, rate.sweep - t) / (rate.soft ? 0.02 : 0.004));
    const f = rate.up ? rate.low * t + span * t * t / (2 * rate.sweep) : rate.high * t - span * t * t / (2 * rate.sweep);
    x[lead + i] = (rate.soft ? 0.6 : 1) * Math.sin(2 * Math.PI * f) * Math.sin(edge * Math.PI / 2) ** 2;
  }
  const start = (rate.sweep + rate.gap) * sr + lead;
  const each = (rate.use + rate.guard) * sr;
  if (rate.carriers) {
    const ph = phases(rate.count);
    const amp = 1 / Math.sqrt(rate.count) / 1.5;
    let b = 0;
    for (let s = 0; s < rate.symbols; s++) {
      if (s) for (let c = 0; c < rate.count; c++) {
        const i = bits[b++] ?? 0;
        const q = bits[b++] ?? 0;
        ph[c] += Math.atan2(q ? -1 : 1, i ? -1 : 1);
      }
      const from = Math.round(start + s * each);
      const to = Math.round(start + (s + 1) * each);
      for (let c = 0; c < rate.count; c++) {
        const w = 2 * Math.PI * (rate.low + c * rate.space) / sr;
        const p = ph[c] - w * (start + s * each + rate.guard * sr);
        for (let i = from; i < to; i++) x[i] += amp * Math.cos(w * i + p);
      }
    }
  } else {
    const each1 = Math.log2(rate.tones);
    const edge = 0.0027 * sr;
    for (let s = 0; s < rate.symbols; s++) {
      const from = Math.round(start + s * each);
      const to = Math.round(start + (s + 1) * each);
      for (let g = 0; g < rate.groups; g++) {
        let k = 0;
        for (let i = 0; i < each1; i++) k = k << 1 | (bits[s * rate.bits + g * each1 + i] ?? 0);
        // Groups interleave, so each one spans the whole band.
        const w = 2 * Math.PI * (rate.low + (k * rate.groups + g) * rate.space) / sr;
        for (let i = from; i < to; i++) {
          const e = Math.min(1, (i - from + 0.5) / edge, (to - i - 0.5) / edge);
          x[i] += Math.sin(w * (i - from) + g * 2) * Math.sin(e * Math.PI / 2) ** 2 / rate.groups;
        }
      }
    }
  }
  for (let i = 0; i < x.length; i++) x[i] = Math.max(-1, Math.min(1, x[i]));
  const out = new Float32Array(x.length - 2 * lead);
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let k = 0; k < h.length; k++) v += h[k] * x[i + k];
    out[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  return out.map((v) => v * (rate.soft ?? 0.95) / peak);
}

// ---- Listening -----------------------------------------------------------------

/** Moves one band down to zero and drops the samples no longer needed. */
export class Tuner {
  constructor(sr, band) {
    const { center, pass, speed } = BANDS[band];
    this.step = Math.round(sr / speed);
    this.rate = sr / this.step;
    const n = 2 * Math.round(sr * 0.00135) + 1;
    const cut = pass / sr;
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.w = 2 * Math.PI * center / sr;
    for (let i = 0; i < n; i++) {
      const t = i - (n - 1) / 2;
      const h = (t ? Math.sin(2 * Math.PI * cut * t) / (Math.PI * t) : 2 * cut) * kaiser(n, 9, i);
      this.re[i] = h * Math.cos(this.w * i);
      this.im[i] = -h * Math.sin(this.w * i);
    }
    this.old = new Float32Array(n - 1);
    this.skip = 0;
    this.turn = 0;
  }

  /** Returns pairs of values, real then imaginary. */
  push(samples) {
    const n = this.re.length;
    const x = new Float32Array(n - 1 + samples.length);
    x.set(this.old);
    x.set(samples, n - 1);
    const out = [];
    let at = this.skip;
    for (; at + n <= x.length; at += this.step) {
      let a = 0;
      let b = 0;
      for (let i = 0; i < n; i++) { const v = x[at + i]; a += this.re[i] * v; b += this.im[i] * v; }
      const c = Math.cos(this.turn);
      const s = Math.sin(this.turn);
      out.push(a * c + b * s, b * c - a * s);
      this.turn = (this.turn + this.w * this.step) % (2 * Math.PI);
    }
    this.skip = at - samples.length;
    this.old = x.slice(samples.length);
    return out;
  }
}

function fft(re, im, back) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const w = (back ? 2 : -2) * Math.PI / len;
    const half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(w * k);
      const s = Math.sin(w * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const a = re[j] * c - im[j] * s;
        const b = re[j] * s + im[j] * c;
        re[j] = re[i] - a; im[j] = im[i] - b;
        re[i] += a; im[i] += b;
      }
    }
  }
}

const N = 4096;
const FOUND = 20; // how far a sweep must stand out. Noise alone averages about 2.
const ECHO = [0.3, 0, 0.1, 0.8]; // share of a tone still ringing in the next symbol
const SHIFTS = [0, -0.2, 0.2, -0.4, 0.4]; // of a tone's width, from movement
const STEPS = [0, 1, -1, 2, -2]; // and whole tones

/** log of the Bessel function I0, near enough. */
export const bessel = (z) => (z < 2 ? z * z / (4 + z * z / 4) : z - 0.5 * Math.log(6.28 * z) + 0.125 / z);

/** Finds and reads frames in the output of a Tuner. */
export class Listener {
  constructor(rate, band) {
    this.sr = rate;
    this.center = BANDS[band].center;
    this.re = new Float32Array(1 << 18);
    this.im = new Float32Array(1 << 18);
    this.len = 0;
    this.searched = 0;
    this.tracks = RATES.filter((r) => r.band === band).map((r) => {
      const n = Math.round(r.sweep * rate);
      const re = new Float32Array(N);
      const im = new Float32Array(N);
      const low = r.low - this.center;
      const high = r.high - this.center;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / rate;
        const turn = (high - low) * t * t / (2 * r.sweep);
        const p = 2 * Math.PI * (r.up ? low * t + turn : high * t - turn);
        re[i] = Math.cos(p);
        im[i] = Math.sin(p);
      }
      fft(re, im);
      return { r, n, re, im, best: null, wait: [], from: 0, peak: 0, peakAt: 0 };
    });
    this.overlap = Math.max(...this.tracks.map((t) => t.n));
    /** Strength of the last sweep heard, 0 to 1. For a meter. */
    this.level = 0;
    this.heard = -1e9;
  }

  /** Takes pairs of values. Returns the frames found, usually none. */
  push(pairs) {
    if (this.len + pairs.length / 2 > this.re.length) this.trim();
    for (let i = 0; i < pairs.length; i += 2) {
      this.re[this.len] = pairs[i];
      this.im[this.len++] = pairs[i + 1];
    }
    const found = [];
    while (this.searched + N <= this.len) this.search();
    for (const t of this.tracks) {
      t.wait = t.wait.filter(({ at, score }) => {
        if (at < t.from) return false;
        if (at + t.end > this.len) return true;
        const f = this.read(t.r, at, score > 2 * FOUND);
        if (f) {
          found.push(f);
          // One sender at a time, so nothing else starts inside this frame.
          for (const o of this.tracks) o.from = at + t.end - Math.round(0.05 * this.sr);
        }
        return false;
      });
    }
    if (this.len - this.heard > 10 * this.sr) this.level = 0;
    return found;
  }

  search() {
    const from = this.searched;
    const hop = N - this.overlap;
    const re = this.re.slice(from, from + N);
    const im = this.im.slice(from, from + N);
    const sum = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) sum[i + 1] = sum[i] + re[i] * re[i] + im[i] * im[i];
    fft(re, im);
    const near = 0.03 * this.sr;
    for (const t of this.tracks) {
      t.end ??= Math.ceil((t.r.sweep + t.r.gap + t.r.body + 0.002) * this.sr);
      const a = new Float32Array(N);
      const b = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        a[i] = re[i] * t.re[i] + im[i] * t.im[i];
        b[i] = im[i] * t.re[i] - re[i] * t.im[i];
      }
      fft(a, b, true);
      for (let i = 0; i < hop; i++) {
        const at = from + i;
        const e = (sum[i + t.n] - sum[i]);
        const score = e > 1e-12 ? (a[i] * a[i] + b[i] * b[i]) / (N * N) / e : 0;
        if (t.best && at - t.best.at > near) {
          // Data can pass for a weak sweep. Next to a strong one, ignore it.
          t.peak = Math.max(t.best.score, t.peak * 0.5 ** ((at - t.peakAt) / this.sr / t.r.time));
          t.peakAt = at;
          if (t.best.score > t.peak / 5) t.wait.push(t.best);
          // Weak matches turn up inside strong frames. Keep the strongest a while.
          const level = Math.min(1, Math.log(t.best.score / FOUND) / 3 + 0.1);
          if (level >= this.level || at - this.heard > 8 * this.sr) {
            this.level = level;
            this.heard = at;
          }
          t.best = null;
        }
        if (score > FOUND && (!t.best || score > t.best.score)) t.best = { at, score };
      }
    }
    this.searched += hop;
  }

  /** Strength of every tone in every symbol, as pairs of values. */
  measure(r, at, shift) {
    const n = Math.floor(r.use * this.sr);
    const out = new Float32Array(r.symbols * r.count * 2);
    const early = r.carriers ? 0.0007 : 0;
    const start = at / this.sr + r.sweep + r.gap + r.guard - early;
    for (let c = 0; c < r.count; c++) {
      const w = 2 * Math.PI * (r.low + (c + shift) * r.space - this.center) / this.sr;
      const cos = Float32Array.from({ length: n }, (_, i) => Math.cos(w * i));
      const sin = Float32Array.from({ length: n }, (_, i) => Math.sin(w * i));
      for (let s = 0; s < r.symbols; s++) {
        const t = (start + s * (r.use + r.guard)) * this.sr;
        const o = Math.round(t);
        let a = 0;
        let b = 0;
        for (let i = 0; i < n; i++) {
          const x = this.re[o + i];
          const y = this.im[o + i];
          a += x * cos[i] + y * sin[i];
          b += y * cos[i] - x * sin[i];
        }
        const p = w * (o - t);
        const q = 2 * (s * r.count + c);
        out[q] = a * Math.cos(p) + b * Math.sin(p);
        out[q + 1] = b * Math.cos(p) - a * Math.sin(p);
      }
    }
    return out;
  }

  /** `hard`: a clear sweep, so a frame is surely here. Try everything. */
  read(r, at, hard) {
    if (r.carriers) return this.check(r, this.phases(r, at));
    const near = this.nearest(r, at);
    for (const whole of hard ? STEPS : [0]) {
      const e = this.loudness(r, at, near + whole);
      for (const echo of hard ? ECHO : [ECHO[0]]) {
        const f = this.check(r, this.loudest(r, e, echo));
        if (f) return f;
      }
    }
    return null;
  }

  check(r, soft) {
    return unpack(fromBits(soft, r), r);
  }

  /** Energy of every tone in every symbol, over that tone's own noise. */
  loudness(r, at, shift) {
    const m = this.measure(r, at, shift);
    const e = new Float32Array(r.symbols * r.count);
    for (let i = 0; i < e.length; i++) e[i] = m[2 * i] ** 2 + m[2 * i + 1] ** 2;
    // A tone is silent most of the time, so its median is its noise.
    for (let c = 0; c < r.count; c++) {
      const all = Float32Array.from({ length: r.symbols }, (_, s) => e[s * r.count + c]).sort();
      const floor = all[r.symbols >> 1] / Math.LN2 + 1e-12;
      for (let s = 0; s < r.symbols; s++) e[s * r.count + c] /= floor;
    }
    return e;
  }

  /** Movement shifts the pitch. Finds by what part of a tone's width. */
  nearest(r, at) {
    let best = { sum: 0, shift: 0 };
    for (const shift of SHIFTS) {
      const sum = this.peaks(r, this.loudness(r, at, shift));
      if (sum > best.sum * 1.01) best = { sum, shift };
    }
    return best.shift;
  }

  /** Mean height of the loudest tone. */
  peaks(r, e) {
    let sum = 0;
    for (let s = 0; s < r.symbols; s++) for (let g = 0; g < r.groups; g++) {
      let top = 0;
      for (let k = 0; k < r.tones; k++) top = Math.max(top, e[s * r.count + k * r.groups + g]);
      sum += Math.sqrt(top);
    }
    return sum / r.symbols / r.groups;
  }

  loudest(r, heard, echo) {
    const n = r.count;
    const e = heard.map((v, i) => v / (1 + echo * (i < n ? 0 : heard[i - n])));
    const snr = Math.max(2, this.peaks(r, e) ** 2 - 1);
    const each = Math.log2(r.tones);
    const soft = new Float32Array(r.symbols * r.bits);
    for (let s = 0; s < r.symbols; s++) for (let g = 0; g < r.groups; g++) {
      const top = new Float32Array(2 * each).fill(-1e9);
      for (let k = 0; k < r.tones; k++) {
        const v = bessel(2 * Math.sqrt(snr * e[s * r.count + k * r.groups + g]));
        for (let b = 0; b < each; b++) { const i = 2 * b + (k >> (each - 1 - b) & 1); if (v > top[i]) top[i] = v; }
      }
      for (let b = 0; b < each; b++) soft[s * r.bits + g * each + b] = top[2 * b] - top[2 * b + 1];
    }
    return soft;
  }

  phases(r, at) {
    const m = this.measure(r, at, 0);
    const n = r.count;
    const d = new Float32Array((r.symbols - 1) * n * 2);
    // The tuner took the centre away, which also turns each symbol against the last.
    const known = 2 * Math.PI * this.center * (r.use + r.guard);
    const kc = Math.cos(known);
    const ks = Math.sin(known);
    const four = new Float64Array(2 * n);
    for (let i = 0; i < d.length; i += 2) {
      const [x, y, u, v] = [m[i + 2 * n], m[i + 2 * n + 1], m[i], m[i + 1]];
      const p1 = x * u + y * v;
      const q1 = y * u - x * v;
      const re = d[i] = p1 * kc - q1 * ks;
      const im = d[i + 1] = q1 * kc + p1 * ks;
      const p = 4 * Math.atan2(im, re);
      const w = Math.hypot(re, im);
      const c = (i / 2) % n;
      four[2 * c] -= w * Math.cos(p);
      four[2 * c + 1] -= w * Math.sin(p);
    }
    // Movement turns each tone in step with its pitch. Find the speed that fits.
    const each = 2 * Math.PI * (r.use + r.guard);
    const most = r.band === 'silent' ? 0.12 / (r.low * (r.use + r.guard)) : 0.003;
    let best = { sum: 0, speed: 0 };
    for (let k = -60; k <= 60; k++) {
      const speed = most * k / 60;
      let a = 0;
      for (let c = 0; c < n; c++) {
        const p = 4 * each * (r.low + c * r.space) * speed;
        a += four[2 * c] * Math.cos(p) + four[2 * c + 1] * Math.sin(p);
      }
      a *= 1 - 0.1 * Math.abs(k) / 60;
      if (a > best.sum) best = { sum: a, speed };
    }
    const soft = new Float32Array(d.length);
    for (let c = 0; c < n; c++) {
      const turn = each * (r.low + c * r.space) * best.speed;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      let mean = 0;
      let power = 0;
      for (let s = 0; s < r.symbols - 1; s++) {
        const i = 2 * (s * n + c);
        soft[i] = d[i] * cos + d[i + 1] * sin;
        soft[i + 1] = d[i + 1] * cos - d[i] * sin;
        mean += Math.abs(soft[i]) + Math.abs(soft[i + 1]);
        power += soft[i] ** 2 + soft[i + 1] ** 2;
      }
      mean /= 2 * (r.symbols - 1);
      const noise = power / (2 * (r.symbols - 1)) - mean * mean;
      const k = mean / (noise + mean * mean * 0.02 + 1e-20);
      for (let s = 0; s < r.symbols - 1; s++) { const i = 2 * (s * n + c); soft[i] *= k; soft[i + 1] *= k; }
    }
    return soft;
  }

  /** Forgets everything too old to be part of a frame. */
  trim() {
    const cut = Math.min(this.searched, this.len - Math.ceil(12 * this.sr));
    if (cut <= 0) return;
    this.re.copyWithin(0, cut, this.len);
    this.im.copyWithin(0, cut, this.len);
    this.len -= cut;
    this.searched -= cut;
    this.heard -= cut;
    for (const t of this.tracks) {
      for (const w of t.wait) w.at -= cut;
      t.wait = t.wait.filter((w) => w.at >= 0);
      t.from -= cut;
      t.peakAt -= cut;
      if (t.best) t.best.at -= cut;
    }
  }
}
