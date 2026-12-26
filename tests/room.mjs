// A simulated room: a phone's speaker, echo, hiss, clock drift and a moving hand.
import { rng } from './motor.mjs';

// snr: sound over noise within the band, dB. echo: seconds to fade by 60 dB.
// direct: straight sound over echo, dB. fall: dB lost by 20 kHz in the speaker
// and microphone. ppm: clock difference. move: metres a second. talk: speech.
export const ROOMS = {
  close: { snr: 25, echo: 0.25, direct: 12, fall: 8, ppm: 60, move: 0.03, talk: 0.05 },
  table: { snr: 16, echo: 0.3, direct: 5, fall: 10, ppm: -80, move: 0, talk: 0.1 },
  room: { snr: 8, echo: 0.35, direct: -2, fall: 12, ppm: 80, move: 0.05, talk: 0.1 },
  hall: { snr: -2, echo: 0.5, direct: -6, fall: 14, ppm: 100, move: 0, talk: 0.1 },
  walk: { snr: 3, echo: 0.35, direct: 0, fall: 12, ppm: 50, move: 0.5, talk: 0.1 },
  edge: { snr: -7, echo: 0.4, direct: -6, fall: 14, ppm: -60, move: 0.1, talk: 0.1 },
  deep: { snr: -10, echo: 0.4, direct: -3, fall: 14, ppm: 60, move: 0, talk: 0.1 },
  lost: { snr: -13, echo: 0.4, direct: -3, fall: 14, ppm: 60, move: 0, talk: 0.1 },
};

// The same for the band people hear: echo lasts longer there, and speech and
// music share it. talk: 0.02 is about as loud as the message.
export const LOUD = {
  close: { snr: 30, echo: 0.4, direct: 12, fall: 3, ppm: 60, move: 0.03, talk: 0.002, heard: true },
  table: { snr: 24, echo: 0.5, direct: 5, fall: 5, ppm: -80, move: 0, talk: 0.004, heard: true },
  room: { snr: 14, echo: 0.5, direct: -2, fall: 6, ppm: 80, move: 0.05, talk: 0.006, heard: true },
  walk: { snr: 8, echo: 0.5, direct: 0, fall: 6, ppm: 50, move: 0.5, talk: 0.01, heard: true },
  hall: { snr: 4, echo: 0.8, direct: -6, fall: 8, ppm: 100, move: 0, talk: 0.01, heard: true },
  party: { snr: 0, echo: 0.6, direct: -3, fall: 8, ppm: -60, move: 0.1, talk: 0.05, heard: true },
  edge: { snr: -7, echo: 0.6, direct: -6, fall: 8, ppm: -60, move: 0.1, talk: 0.02, heard: true },
};

export function play(x, m, sr, seed = 1) {
  const r = rng(seed);
  // Speaker and microphone: weaker towards the top of the band.
  const [from, to, bend, over] = m.heard ? [500, 9000, 1750, 4000] : [16_000, 21_500, 17_500, 2500];
  const n = 48;
  const taps = Float32Array.from({ length: 2 * n + 1 }, (_, i) => {
    const t = (i - n) / sr;
    let v = 0;
    for (let f = from; f < to; f += 100) v += 10 ** (-m.fall * Math.max(0, f - bend) / over / 20) * Math.cos(2 * Math.PI * f * t);
    return v * (0.5 + 0.5 * Math.cos(Math.PI * (i - n) / (n + 1))) * 200 / sr;
  });
  const lead = Math.round(sr * 0.4);
  const y = new Float32Array(x.length + lead + Math.round(sr * 0.9));
  // Clock and movement stretch the sound: read it at a slightly wrong speed.
  const speed = 1 + m.ppm / 1e6 + m.move / 343;
  const direct = new Float32Array(Math.ceil(x.length / speed) + 40);
  for (let i = 0; i < direct.length; i++) {
    const t = i * speed;
    const o = Math.floor(t);
    let v = 0;
    for (let k = -15; k <= 16; k++) {
      const s = x[o + k];
      if (s) { const d = t - o - k; v += s * (Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos(Math.PI * d / 17)); }
    }
    direct[i] = v;
  }
  const speaker = new Float32Array(direct.length + 2 * n);
  for (let i = 0; i < speaker.length; i++) { let v = 0; for (let k = 0; k <= 2 * n; k++) v += taps[k] * (direct[i - k] ?? 0); speaker[i] = v; }
  const paths = [[0, 1]];
  let power = 0;
  for (let i = 0; i < 160; i++) {
    const at = r() * Math.min(m.echo * 0.6, 0.25) + 0.001;
    const g = r.gauss() * 10 ** (-3 * at / m.echo);
    paths.push([Math.round(at * sr), g]);
    power += g * g;
  }
  const scale = 10 ** (-m.direct / 20) / Math.sqrt(power);
  for (const [at, g] of paths) {
    const k = at || g !== 1 ? g * scale : 1;
    for (let i = 0; i < speaker.length && lead + at + i < y.length; i++) y[lead + at + i] += k * speaker[i];
  }
  let p = 0;
  for (let i = lead; i < lead + speaker.length; i++) p += y[i] * y[i];
  // White noise spreads over sr/2; the band is 2,400 Hz of it.
  const noise = Math.sqrt(p / speaker.length / 10 ** (m.snr / 10) * (sr / 2) / 2400);
  let voice = 0;
  let loud = 0;
  let f = 140;
  for (let i = 0; i < y.length; i++) {
    if (i % Math.round(sr * 0.13) === 0) { f = 110 + r() * 90; loud = r() < 0.6 ? r() : 0; }
    voice += 2 * Math.PI * f / sr;
    let v = 0;
    for (const h of [1, 2, 5, 11, 19]) v += Math.sin(h * voice) / h;
    y[i] = y[i] * 0.02 + noise * 0.02 * r.gauss() + m.talk * loud * v;
  }
  return y;
}
