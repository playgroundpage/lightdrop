// The vibration link: bytes to motor pulses and back. Pure functions, no page.
//
// A motor can only be switched on and off, and it starts and stops slowly. The
// moment it starts is its sharpest feature, so data sits in the time between
// starts: each gap is one of four lengths and carries two bits.
//
// One frame is a fixed run of pulses, then `seq, chunks, 8 data bytes, crc16`.
// Frames past the last chunk carry Reed-Solomon parity, so any `chunks` frames
// rebuild the message, whichever were missed.

export const CHUNK = 8;
export const MAX_BYTES = 1000;
const BODY = CHUNK + 4;
const SYNC = [3, 0, 3, 3, 0];
const GAPS = SYNC.length + BODY * 4;
export const PAUSE = 450; // ms of silence between frames

/** Times in ms: pulse length, shortest gap between starts, step between gaps. */
export const RATES = [
  { name: 'Slow', on: 60, base: 152, step: 40 },
  { name: 'Normal', on: 36, base: 92, step: 24 },
  { name: 'Quick', on: 28, base: 72, step: 16 },
];

export const frameTime = (r) => r.on + GAPS * (r.base + 1.5 * r.step) + PAUSE;

// ---- Reed-Solomon over GF(256) -------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);

/** Value at `x` of the polynomial through `points`, a list of [x, chunk]. */
export function interpolate(points, x) {
  const out = new Uint8Array(CHUNK);
  for (const [xi, chunk] of points) {
    let c = 1;
    for (const [xj] of points) if (xj !== xi) c = mul(c, div(x ^ xj, xi ^ xj));
    for (let b = 0; b < CHUNK; b++) out[b] ^= mul(c, chunk[b]);
  }
  return out;
}

export function crc16(bytes) {
  let c = 0xffff;
  for (const b of bytes) {
    c ^= b << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : c << 1;
  }
  return c;
}

/** Fixed pseudo-random bytes, so long runs of one value never reach the motor. */
function mask(seq) {
  let s = (seq + 1) * 0x9e3779b1;
  return Uint8Array.from({ length: CHUNK }, () => {
    s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5;
    return (s ^ (s >>> 13)) & 255;
  });
}

// ---- Message -------------------------------------------------------------------

/** Adds padding and a check to `bytes` and cuts the result into chunks. */
export function split(bytes) {
  const pad = (CHUNK - ((bytes.length + 3) % CHUNK)) % CHUNK;
  const all = new Uint8Array(bytes.length + 3 + pad);
  all[0] = pad;
  all.set(bytes, 1);
  const c = crc16(all.subarray(0, all.length - 2));
  all.set([c >> 8, c & 255], all.length - 2);
  return Array.from({ length: all.length / CHUNK }, (_, i) => all.subarray(i * CHUNK, (i + 1) * CHUNK));
}

/** Gaps between pulse starts, in ms, for frame `seq` (0 to 255). */
export function frame(chunks, seq, rate) {
  const data = seq < chunks.length ? chunks[seq] : interpolate(chunks.map((c, i) => [i, c]), seq);
  const body = new Uint8Array(BODY);
  body[0] = seq;
  body[1] = chunks.length;
  const m = mask(seq);
  for (let i = 0; i < CHUNK; i++) body[2 + i] = data[i] ^ m[i];
  const c = crc16(body.subarray(0, BODY - 2));
  body[BODY - 2] = c >> 8;
  body[BODY - 1] = c & 255;
  const symbols = [...SYNC];
  for (const b of body) for (let k = 6; k >= 0; k -= 2) symbols.push(gray((b >> k) & 3));
  return symbols.map((s) => rate.base + s * rate.step);
}
// Neighbouring gap lengths differ in one bit. This mapping is its own inverse.
const gray = (v) => v ^ (v >> 1);

/** Collects frames until the message is whole. */
export class Assembler {
  frames = new Map();
  chunks = 0;

  /** Returns the message bytes when complete, else null. */
  add({ seq, chunks, data }) {
    if (chunks !== this.chunks) {
      this.frames.clear();
      this.chunks = chunks;
    }
    this.frames.set(seq, data);
    if (this.frames.size < chunks) return null;
    const all = [...this.frames];
    const whole = this.solve(all.slice(-chunks));
    if (whole || all.length === chunks) return whole;
    // One frame may be a false match. Leave each out in turn.
    for (let i = 0; i < all.length; i++) {
      const r = this.solve(all.filter((_, j) => j !== i).slice(-chunks));
      if (r) return r;
    }
    return null;
  }

  solve(points) {
    const n = this.chunks;
    const all = new Uint8Array(n * CHUNK);
    const have = new Map(points);
    for (let i = 0; i < n; i++) all.set(have.get(i) ?? interpolate(points, i), i * CHUNK);
    const end = all.length - 2;
    if (((all[end] << 8) | all[end + 1]) !== crc16(all.subarray(0, end)) || all[0] >= CHUNK) return null;
    return all.slice(1, end - all[0]);
  }
}

// ---- Listening -----------------------------------------------------------------

const BANDS = [140, 210, 320, 520, 1000, 2000, 4200];

/** Splits sound into bands and reports the level of each every few ms. */
export class Bands {
  constructor(sampleRate) {
    this.hop = Math.round(sampleRate * 0.004);
    this.hopMs = this.hop / sampleRate * 1000;
    this.n = 0;
    this.f = BANDS.map((hz) => {
      const w = 2 * Math.PI * hz / sampleRate;
      const a = Math.sin(w) / (2 * 1.6);
      return { b: a / (1 + a), a1: -2 * Math.cos(w) / (1 + a), a2: (1 - a) / (1 + a), x1: 0, x2: 0, y1: 0, y2: 0, e: 0 };
    });
  }

  /** Calls `out` with an array of log levels for every hop finished. */
  push(samples, out) {
    let at = 0;
    while (at < samples.length) {
      const end = Math.min(samples.length, at + this.hop - this.n);
      for (const f of this.f) {
        let { x1, x2, y1, y2, e } = f;
        for (let i = at; i < end; i++) {
          const x = samples[i];
          const y = f.b * (x - x2) - f.a1 * y1 - f.a2 * y2;
          x2 = x1; x1 = x; y2 = y1; y1 = y;
          e += y * y;
        }
        Object.assign(f, { x1, x2, y1: Math.abs(y1) < 1e-20 ? 0 : y1, y2, e });
      }
      this.n += end - at;
      at = end;
      if (this.n === this.hop) {
        out(this.f.map((f) => Math.log(f.e / this.hop + 1e-11)));
        for (const f of this.f) f.e = 0;
        this.n = 0;
      }
    }
  }
}

// Which bands each reading combines. Motors and surfaces differ, so several are
// tried and the frame check decides.
const MIXES = [[0], [1], [2], [4], [6], [0, 1], [1, 2], [2, 3, 4], [4, 5, 6], [0, 1, 2, 3, 4, 5, 6]];

/** Finds frames in a stream of band levels. */
export class Listener {
  constructor(hopMs, bands = BANDS.length) {
    this.hop = hopMs;
    this.mixes = bands === 1 ? [[0]] : MIXES;
    this.sum = Array.from({ length: bands }, () => [0]); // running totals
    this.len = 0;
    this.done = 0; // reading before this point is finished with
    this.tracks = RATES.flatMap((rate) => this.mixes.map((mix) => ({
      rate, mix, on: Math.max(2, Math.round(rate.on / hopMs)), s: [], power: 1, last: -1e9, hopes: [],
      sync: [0, ...SYNC].map((_, i) => SYNC.slice(0, i).reduce((t, k) => t + rate.base + k * rate.step, 0) / hopMs),
    })));
    /** How strongly pulses stand out, 0 (a quiet room) to 1. For a meter. */
    this.level = 0;
  }

  /** Takes one set of levels. Returns the frames found, usually none. */
  push(levels) {
    levels.forEach((v, b) => { const s = this.sum[b]; s.push(s[s.length - 1] + v); });
    this.len++;
    const found = [];
    for (const t of this.tracks) this.advance(t);
    if (this.len % Math.round(200 / this.hop) === 0) {
      for (const t of this.tracks) this.attempt(t, found);
      this.trim();
    }
    return found;
  }

  /** Adds the latest pulse-start score: level just after minus just before. */
  advance(t) {
    const at = this.len - t.on;
    if (at < 0) return;
    const from = Math.max(0, at - t.on);
    let v = 0;
    for (const b of t.mix) {
      const s = this.sum[b];
      const after = (s[at + t.on] - s[at]) / t.on;
      const before = at > from ? (s[at] - s[from]) / (at - from) : after;
      // A click can be huge in one band. Do not let it outvote the rest.
      v += Math.max(-4, Math.min(4, after - before));
    }
    t.s.push(v);
    t.power += (v * v - t.power) * this.hop / 2500;
    // Does the fixed run of pulses end here?
    const start = at - Math.ceil(t.sync[SYNC.length]) - 1;
    if (start < this.done) return;
    let sum = 0;
    let low = Infinity;
    for (const o of t.sync) {
      const i = start + Math.round(o);
      const m = Math.max(t.s[i - 1] ?? 0, t.s[i], t.s[i + 1] ?? 0);
      sum += m;
      low = Math.min(low, m);
    }
    const score = sum / t.sync.length / Math.sqrt(t.power + 1e-3);
    if (t.rate === RATES[1] && t.mix === this.mixes[this.mixes.length - 1]) {
      this.level += (Math.max(0, Math.min(1, (Math.sqrt(t.power) - 1.7) / 6)) - this.level) * 0.05;
    }
    if (score < 0.9 || low < 0) return;
    const near = t.hopes[t.hopes.length - 1];
    if (near && start - near.at < t.rate.base / this.hop / 2) {
      if (score > near.score) Object.assign(near, { at: start, score });
    } else {
      t.hopes.push({ at: start, score, next: start + GAPS * (t.rate.base + 0.9 * t.rate.step) / this.hop });
    }
  }

  attempt(t, found) {
    const longest = GAPS * (t.rate.base + 3 * t.rate.step) / this.hop + 40;
    t.hopes = t.hopes.filter((h) => {
      if (h.at < this.done) return false;
      if (this.len < h.next) return true;
      h.next = this.len + 700 / this.hop;
      const r = this.read(t, h.at);
      if (r) {
        found.some((f) => f.seq === r.seq) || found.push(r);
        this.done = r.end;
        return false;
      }
      return this.len - h.at < longest;
    });
    if (t.hopes.length > 6) t.hopes = t.hopes.sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.at - b.at);
  }

  /** The most likely gaps after a sync at `at`, by dynamic programming over
      every pulse and every position it could have. */
  read(t, at) {
    const { rate, s } = t;
    const n = BODY * 4;
    const gap = [0, 1, 2, 3].map((k) => (rate.base + k * rate.step) / this.hop);
    const origin = at + Math.round(t.sync[SYNC.length]) - 2;
    const span = Math.min(s.length - origin, Math.ceil(n * gap[3]) + 6);
    if (span < n * gap[0]) return null;
    let best = new Float32Array(span).fill(-1e9);
    for (let i = 0; i < 5; i++) best[i] = s[origin + i] - Math.abs(i - 2) * 0.05;
    const back = [];
    const drift = 0.12 * Math.sqrt(t.power);
    for (let p = 1; p <= n; p++) {
      const now = new Float32Array(span).fill(-1e9);
      const from = new Uint8Array(span);
      const lo = Math.max(0, Math.floor(p * gap[0]) - p - 2);
      const hi = Math.min(span - 1, Math.ceil(p * gap[3]) + p + 4);
      for (let k = 0; k < 4; k++) {
        // Whole hops do not divide the gaps exactly, so alternate roundings.
        const g = Math.round(p * gap[k]) - Math.round((p - 1) * gap[k]);
        for (let d = -1; d <= 1; d++) {
          const cost = d ? drift : 0;
          for (let i = Math.max(lo, g + d); i <= hi; i++) {
            const v = best[i - g - d] - cost;
            if (v > now[i]) { now[i] = v; from[i] = k * 3 + d + 1; }
          }
        }
      }
      for (let i = lo; i <= hi; i++) {
        const j = origin + i;
        // Starts wander by a few ms; the neighbours count, slightly less.
        now[i] += Math.max(s[j], 0.92 * Math.max(s[j - 1] ?? -9, s[j + 1] ?? -9));
      }
      back.push(from);
      best = now;
    }
    let end = 0;
    for (let i = 1; i < span; i++) if (best[i] > best[end]) end = i;
    const symbols = new Array(n);
    let i = end;
    for (let p = n; p >= 1; p--) {
      const c = back[p - 1][i];
      const k = (c / 3) | 0;
      symbols[p - 1] = k;
      i -= Math.round(p * gap[k]) - Math.round((p - 1) * gap[k]) + (c % 3) - 1;
    }
    const body = new Uint8Array(BODY);
    symbols.forEach((v, j) => { body[j >> 2] = (body[j >> 2] << 2) | gray(v); });
    const seq = body[0];
    const chunks = body[1];
    if (((body[BODY - 2] << 8) | body[BODY - 1]) !== crc16(body.subarray(0, BODY - 2))) return null;
    if (!chunks || chunks > Math.ceil((MAX_BYTES + 4) / CHUNK)) return null;
    const m = mask(seq);
    return { seq, chunks, data: body.slice(2, 2 + CHUNK).map((b, j) => b ^ m[j]), rate: rate.name, end: origin + end + t.on };
  }

  /** Forgets everything too old to be part of a frame. */
  trim() {
    const keep = Math.ceil(18000 / this.hop);
    const cut = this.len - keep;
    if (cut < keep) return;
    this.len -= cut;
    this.done = Math.max(0, this.done - cut);
    this.sum = this.sum.map((s) => s.slice(cut));
    for (const t of this.tracks) {
      t.s = t.s.slice(cut);
      t.hopes = t.hopes.filter((h) => h.at >= cut).map((h) => ({ ...h, at: h.at - cut, next: h.next - cut }));
    }
  }
}
