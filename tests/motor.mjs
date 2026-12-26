// A simulated phone motor, heard by a microphone pressed against it.

export function rng(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  u.gauss = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
  return u;
}

// rise/fall: how fast the motor starts and stops, ms. jitter: random delay of
// each start, ms. level/noise: loudness of motor and room. talk: speech nearby.
export const MOTORS = {
  modern: { hz: 170, rise: 9, fall: 14, jitter: 2, level: 0.05, noise: 0.003, talk: 0, spin: false },
  average: { hz: 205, rise: 18, fall: 28, jitter: 3, level: 0.03, noise: 0.004, talk: 0, spin: false },
  old: { hz: 190, rise: 38, fall: 60, jitter: 5, level: 0.05, noise: 0.004, talk: 0, spin: true },
  noisy: { hz: 170, rise: 12, fall: 20, jitter: 3, level: 0.03, noise: 0.007, talk: 0.005, spin: false },
  shouted: { hz: 170, rise: 12, fall: 20, jitter: 3, level: 0.02, noise: 0.012, talk: 0.012, spin: false },
};

/** `pulses` is a list of [start, length] in ms. */
export function hear(pulses, m, sampleRate, seed = 1) {
  const r = rng(seed);
  const end = Math.max(...pulses.map((p) => p[0] + p[1])) + 800;
  const out = new Float32Array(Math.ceil(end * sampleRate / 1000));
  const real = pulses.map(([a, n]) => { const d = Math.max(0, m.jitter * (1 + r.gauss())); return [a + d, a + d + n + r.gauss() * m.jitter * 0.4]; });
  const ms = 1000 / sampleRate;
  let i = 0, amp = 0, ph = 0, lp = 0, voice = 0, f1 = 0, f2 = 0, talkOn = 0;
  for (let n = 0; n < out.length; n++) {
    const t = n * ms;
    while (i < real.length - 1 && t >= real[i + 1][0]) i++;
    const on = t >= real[i][0] && t < real[i][1] ? 1 : 0;
    amp += (on - amp) * ms / (on > amp ? m.rise : m.fall);
    ph += 2 * Math.PI * m.hz * (m.spin ? 0.3 + 0.7 * amp : 1) / sampleRate;
    const a = m.spin ? amp * amp : amp;
    const w = r.gauss();
    lp += (w - lp) * 0.08;
    if (n % (sampleRate * 0.12 | 0) === 0) { talkOn = r() < 0.6 ? r() : 0; f1 = 110 + r() * 90; }
    f2 += (talkOn - f2) * 0.002;
    voice += 2 * Math.PI * f1 / sampleRate;
    const talk = m.talk * f2 * (Math.sin(voice) + 0.7 * Math.sin(2 * voice) + 0.6 * Math.sin(5 * voice) + 0.4 * Math.sin(11 * voice));
    out[n] = m.level * a * (Math.sin(ph) + 0.35 * Math.sin(2 * ph + 1) + 0.2 * Math.sin(3 * ph) + 0.12 * Math.sin(7 * ph) + 0.06 * w)
      + m.noise * (0.3 * w + 1.8 * lp) + talk;
  }
  return out;
}
