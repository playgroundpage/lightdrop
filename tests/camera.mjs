// A simulated phone camera watching a screen or a flashlight.
import { rng } from './motor.mjs';

// size: share of the picture's width the light covers. glow: its strength against
// the camera's normal exposure. spill: light it throws on everything else.
// ambient: brightness of the scene. shake: hand movement, share of the picture.
export const SCENES = {
  face: { size: 0.7, glow: 1, spill: 0.05, ambient: 0.15, fps: 30, exposure: 12, noise: 2, shake: 0.004 },
  desk: { size: 0.2, glow: 1, spill: 0.02, ambient: 0.3, fps: 30, exposure: 16, noise: 3, shake: 0.004 },
  across: { size: 0.06, glow: 1, spill: 0, ambient: 0.35, fps: 30, exposure: 20, noise: 3, shake: 0.006 },
  wall: { size: 0, glow: 0, spill: 0.12, ambient: 0.12, fps: 30, exposure: 33, noise: 4, shake: 0.004 },
  dark: { size: 0.3, glow: 3, spill: 0.1, ambient: 0.02, fps: 24, exposure: 41, noise: 6, shake: 0.006 },
  street: { size: 0.012, glow: 6, spill: 0, ambient: 0.4, fps: 30, exposure: 5, noise: 3, shake: 0.008 },
};
export const W = 160;
export const H = 120;

/** `light(t)` gives linear red, green, blue. Calls `out(t, pixels)` per picture. */
export function film(light, seconds, m, seed, out, lose = 0.02) {
  const r = rng(seed);
  const back = Float32Array.from({ length: W * H }, (_, i) => m.ambient * (0.5 + 0.5 * Math.sin(i % W / 9) * Math.sin(Math.floor(i / W) / 7) + 0.4 * r()));
  let gain = 1;
  const white = [1, 1, 1];
  let [sx, sy] = [0, 0];
  const cx = 0.3 + 0.4 * r();
  const cy = 0.35 + 0.3 * r();
  // How this camera mixes screen colours, then how it makes them vivid again.
  const mix = [[0.8, 0.17, 0.03], [0.12, 0.76, 0.12], [0.02, 0.2, 0.78]];
  const px = new Uint8ClampedArray(W * H * 4);
  const readout = 0.022;
  const start = r() / m.fps;
  for (let f = 0; f / m.fps < seconds; f++) {
    const t = start + f / m.fps + r() * 0.002;
    sx += (r.gauss() * m.shake - sx * 0.1);
    sy += (r.gauss() * m.shake - sy * 0.1);
    const x0 = (cx + sx) * W;
    const y0 = (cy + sy) * H;
    const half = m.size * W / 2;
    const seen = [0, 0, 0];
    let bright = 0;
    for (let y = 0; y < H; y++) {
      const l = [0, 0, 0];
      const end = t + readout * y / H;
      for (let k = 0; k < 6; k++) { const c = light(end - m.exposure / 1000 * (k + 0.5) / 6); for (let i = 0; i < 3; i++) l[i] += c[i] / 6; }
      const dy = Math.max(0, Math.min(1, half * 0.7 + 0.5 - Math.abs(y - y0)));
      for (let x = 0; x < W; x++) {
        const at = y * W + x;
        const on = dy * Math.max(0, Math.min(1, half + 0.5 - Math.abs(x - x0)));
        const lit = on * m.glow + m.spill;
        for (let i = 0; i < 3; i++) {
          const v = (back[at] * (1 - on) + lit * (mix[i][0] * l[0] + mix[i][1] * l[1] + mix[i][2] * l[2])) * gain * white[i];
          seen[i] += v;
          bright += Math.min(1, v);
          px[at * 4 + i] = 255 * Math.min(1, v) ** 0.45 + r.gauss() * m.noise;
        }
      }
    }
    if (r() >= lose) out(t + readout / 2, px); // now and then a picture is lost
    // Exposure and white balance chase the picture.
    gain *= (0.22 / (bright / W / H / 3 + 1e-3)) ** 0.06;
    const grey = (seen[0] + seen[1] + seen[2]) / 3;
    for (let i = 0; i < 3; i++) white[i] = Math.max(0.5, Math.min(2.2, white[i] * (grey / (seen[i] + 1e-6)) ** 0.03));
  }
}
