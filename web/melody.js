// Sound that is pleasant to be near.
//
// Far: the message is the tune. Two music-box voices each strike one of eight
// notes at every step, which carries three bits a voice. The notes on offer come
// from the five-note scale of the current chord, so any message stays in harmony.
// Every frame opens with the same theme: the receiver finds its place by it, and
// people come to know it.
//
// Room and Near: `song` plays above quiet data. See tone.js.

import { BANDS, RATES, bessel, dataFor, fromBits, pack, toBits, unpack } from './tone.js';

const pitch = (key) => 440 * 2 ** ((key - 69) / 12); // key as on a piano, 69 is A4

// ---- Harmony -------------------------------------------------------------------

const CHORDS = {
  C: { scale: [0, 2, 4, 7, 9], pad: [48, 55, 60, 64] },
  G: { scale: [7, 9, 11, 2, 4], pad: [43, 55, 59, 62] },
  Am: { scale: [9, 0, 2, 4, 7], pad: [45, 52, 60, 64] },
  F: { scale: [5, 7, 9, 0, 2], pad: [41, 53, 60, 57] },
};
// One chord a bar. The theme is the first bar, and the last leads back to it.
const BARS = ['C', 'Am', 'F', 'C', 'G', 'Am', 'F', 'G', 'C', 'F', 'G'];
const THEME = [[2, 4, 5, 7, 4, 5, 2, 3], [1, 2, 4, 3, 2, 4, 1, 0]];

/** The sixteen notes on offer in a bar: eight for the low voice, eight for the high. */
const offer = Object.fromEntries(Object.entries(CHORDS).map(([name, { scale }]) => {
  const keys = [];
  for (let k = 67; keys.length < 16; k++) if (scale.includes(k % 12)) keys.push(k);
  return [name, keys];
}));
const barOf = (step) => BARS[Math.floor(step / 8) % BARS.length];
const KEYS = [...new Set(Object.values(offer).flat())].sort((a, b) => a - b);
const place = Object.fromEntries(Object.entries(offer).map(([n, keys]) => [n, keys.map((k) => KEYS.indexOf(k))]));

// ---- Playing -------------------------------------------------------------------

const RING = 0.17; // seconds for a note to fade to a third

/** Adds one struck note to `out`. */
function strike(out, sr, at, hz, loud, ring = RING, bright = 0.16) {
  const from = Math.round(at * sr);
  const n = Math.min(out.length - from, Math.round(ring * 6 * sr));
  const w = 2 * Math.PI * hz / sr;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const rise = t < 0.006 ? Math.sin(Math.PI / 2 * t / 0.006) ** 2 : 1;
    // The second part is the shimmer of a metal bar. It falls between notes.
    out[from + i] += loud * rise * (Math.exp(-t / ring) * Math.sin(w * i) + bright * Math.exp(-t * 4 / ring) * Math.sin(2.756 * w * i));
  }
}

/** Adds a soft held chord, well below the notes that carry data. */
function hold(out, sr, at, keys, seconds, loud) {
  const from = Math.round(at * sr);
  const n = Math.min(out.length - from, Math.round(seconds * 1.25 * sr));
  for (const k of keys) {
    const w = 2 * Math.PI * pitch(k) / sr;
    for (let i = 0; i < n; i++) {
      const x = i / n;
      out[from + i] += loud * Math.sin(Math.PI * x) ** 2 * Math.sin(w * i);
    }
  }
}

export const TAIL = 0.9; // seconds a frame rings on into the next

/** The sound of frame `seq`. It lasts `rate.time` and then rings on for TAIL. */
export function frame(message, seq, rate, sr) {
  const bits = toBits(pack(message.session, message.chunks.length, seq, dataFor(message, seq)), rate);
  const out = new Float32Array(Math.round((rate.time + TAIL) * sr));
  for (let step = 0; step < rate.lead + rate.symbols; step++) {
    const beat = step % 4 === 0 ? 1 : step % 2 === 0 ? 0.88 : 0.8;
    for (let g = 0; g < 2; g++) {
      let k = 0;
      if (step < rate.lead) k = THEME[g][step];
      else for (let i = 0; i < 3; i++) k = k << 1 | (bits[(step - rate.lead) * 6 + g * 3 + i] ?? 0);
      strike(out, sr, step * rate.each, pitch(offer[barOf(step)][g * 8 + k]), (g ? 0.2 : 0.27) * beat);
    }
  }
  for (let b = 0; b < rate.steps / 8; b++) hold(out, sr, b * 8 * rate.each, CHORDS[barOf(b * 8)].pad, 8 * rate.each, 0.03);
  return out;
}

/** Sixteen seconds of music that loops, all below the band that carries data. */
export function song(sr) {
  const beat = 0.25;
  const bars = ['C', 'G', 'Am', 'F', 'C', 'G', 'F', 'C'];
  const tune = [
    [76, 0, 79, 0, 84, 0, 79, 76], [74, 0, 79, 0, 83, 0, 79, 0],
    [72, 0, 76, 0, 81, 0, 79, 76], [77, 0, 76, 0, 72, 0, 0, 0],
    [76, 0, 79, 0, 84, 0, 86, 84], [83, 0, 79, 0, 74, 0, 79, 0],
    [81, 0, 79, 77, 76, 0, 74, 0], [72, 0, 0, 0, 67, 0, 0, 0],
  ];
  const n = Math.round(bars.length * 8 * beat * sr);
  const long = new Float32Array(n + 3 * sr);
  bars.forEach((name, b) => {
    const at = b * 8 * beat;
    const [bass, ...rest] = CHORDS[name].pad;
    hold(long, sr, at, [bass, ...rest], 8 * beat, 0.035);
    [0, 1, 2, 3, 2, 1, 2, 1].forEach((k, i) => strike(long, sr, at + i * beat, pitch([bass + 12, ...rest][k]), 0.09, 0.35, 0));
    tune[b].forEach((k, i) => { if (k) strike(long, sr, at + i * beat, pitch(k), 0.26, 0.4, 0); });
  });
  // What rings past the end belongs to the start of the next round.
  const out = long.slice(0, n);
  for (let i = n; i < long.length; i++) out[i - n] += long[i];
  return out;
}

// ---- Listening -----------------------------------------------------------------

const HOP = 0.01; // seconds between looks
const FOUND = 0.3; // share of each voice's sound that the theme's notes must hold
const ECHO = [0.25, 0.1, 0.6, 0];
const EARLY = [0, 2, 4]; // looks to step back, for when an echo of the theme was louder than the theme

/** Finds and reads frames in the output of a Tuner. */
export class Listener {
  constructor(sr) {
    this.sr = sr;
    this.rate = RATES.find((r) => r.band === 'music');
    this.hop = Math.round(HOP * sr);
    this.each = this.rate.each * sr / this.hop; // looks per step
    this.n = Math.round(0.13 * sr);
    this.re = [];
    this.im = [];
    this.looks = []; // strength of every key at each look
    this.first = 0; // number of the first look still kept
    this.wave = KEYS.map((k) => {
      const w = 2 * Math.PI * (pitch(k) - BANDS.music.center) / sr;
      // Weighted like the note itself, which starts loud and fades.
      return Float32Array.from({ length: 2 * this.n }, (_, i) => {
        const j = i >> 1;
        const t = j / sr;
        const e = Math.min(1, t / 0.006) * Math.exp(-t / RING) * Math.min(1, (this.n - j) / sr / 0.02);
        return e * (i & 1 ? Math.sin(w * j) : Math.cos(w * j));
      });
    });
    this.wait = [];
    this.best = null;
    this.from = 0;
    this.level = 0;
    this.heard = -1e9;
  }

  push(pairs) {
    for (let i = 0; i < pairs.length; i += 2) { this.re.push(pairs[i]); this.im.push(pairs[i + 1]); }
    let at = 0;
    const found = [];
    for (; at + this.n <= this.re.length; at += this.hop) {
      this.looks.push(this.look(at));
      this.follow(found);
    }
    if (at) { this.re = this.re.slice(at); this.im = this.im.slice(at); }
    const spare = this.looks.length - Math.ceil(25 / HOP);
    if (spare > 500) { this.looks.splice(0, spare); this.first += spare; }
    return found;
  }

  look(at) {
    const { re, im, n } = this;
    return Float32Array.from(this.wave, (w) => {
      let a = 0;
      let b = 0;
      for (let i = 0; i < n; i++) {
        const x = re[at + i];
        const y = im[at + i];
        a += x * w[2 * i] + y * w[2 * i + 1];
        b += y * w[2 * i] - x * w[2 * i + 1];
      }
      return a * a + b * b;
    });
  }

  at(look) {
    return this.looks[Math.round(look) - this.first];
  }

  follow(found) {
    const { rate, each } = this;
    const now = this.first + this.looks.length - 1;
    const start = now - Math.ceil((rate.lead - 1) * each) - 1;
    if (start < this.first) return;
    const score = this.match(start);
    if (this.best && start - this.best.at > 0.12 / HOP) { this.wait.push(this.best); this.best = null; }
    if (score > FOUND && (!this.best || score > this.best.score)) this.best = { at: start, score };
    this.wait = this.wait.filter(({ at, score: s }) => {
      if (at < this.from) return false;
      if (s > 0.42 && s > this.level) { this.level = Math.min(1, s * 1.1); this.heard = now; }
      if (at + (rate.lead + rate.symbols) * each > now) return true;
      let f = null;
      for (const back of EARLY) if (!f && at - back >= this.first) f = this.read(at - back);
      if (f) { found.push(f); this.from = at + (rate.steps - 2) * each; }
      return false;
    });
    if (now - this.heard > 12 / HOP) this.level = 0;
  }

  /** How much of what sounds is the theme, if it began at look `start`. */
  match(start) {
    let sum = 0;
    for (let s = 0; s < this.rate.lead; s++) {
      const e = this.at(start + s * this.each);
      for (let g = 0; g < 2; g++) {
        let all = 1e-12;
        for (let k = 0; k < 8; k++) all += e[place.C[g * 8 + k]];
        sum += e[place.C[g * 8 + THEME[g][s]]] / all;
      }
    }
    return sum / this.rate.lead / 2;
  }

  read(at) {
    const { rate, each } = this;
    const steps = rate.lead + rate.symbols;
    const looks = Array.from({ length: steps }, (_, s) => this.at(at + s * each));
    // A note is silent most of the time, so its median is its noise.
    const floor = KEYS.map((_, k) => looks.map((e) => e[k]).sort((a, b) => a - b)[steps >> 1] / Math.LN2 + 1e-12);
    for (const echo of ECHO) {
      const e = looks.map((l, s) => l.map((v, k) => v / (floor[k] + echo * (s ? looks[s - 1][k] : 0))));
      let sum = 0;
      const total = new Float64Array(KEYS.length);
      const count = new Float64Array(KEYS.length);
      for (let s = rate.lead; s < steps; s++) for (let g = 0; g < 2; g++) {
        let top = 0;
        for (let k = 0; k < 8; k++) {
          const key = place[barOf(s)][g * 8 + k];
          top = Math.max(top, e[s][key]);
          total[key] += e[s][key];
          count[key]++;
        }
        sum += Math.sqrt(top);
      }
      const snr = Math.max(2, (sum / rate.symbols / 2) ** 2 - 1);
      // Echo can cancel a note wherever the microphone is. Each note is struck about
      // one time in eight, so its average tells how well this room carries it.
      const own = KEYS.map((_, k) => Math.min(4 * snr, Math.max(0.1, 8 * (total[k] / Math.max(1, count[k]) - 1))));
      for (const power of [own, own.map(() => snr)]) {
        const f = unpack(fromBits(this.weigh(e, power), rate), rate);
        if (f) return f;
      }
    }
    return null;
  }

  /** Soft bits from the strength of every note, given how strong each should be. */
  weigh(e, power) {
    const { rate } = this;
    const soft = new Float32Array(rate.symbols * 6);
    for (let s = 0; s < rate.symbols; s++) for (let g = 0; g < 2; g++) {
      const step = s + rate.lead;
      const top = new Float32Array(6).fill(-1e9);
      for (let k = 0; k < 8; k++) {
        const key = place[barOf(step)][g * 8 + k];
        const v = bessel(2 * Math.sqrt(power[key] * e[step][key])) - power[key];
        for (let b = 0; b < 3; b++) { const i = 2 * b + (k >> (2 - b) & 1); if (v > top[i]) top[i] = v; }
      }
      for (let b = 0; b < 3; b++) soft[s * 6 + g * 3 + b] = top[2 * b] - top[2 * b + 1];
    }
    return soft;
  }
}
