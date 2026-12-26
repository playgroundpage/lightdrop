//! A simulated phone camera looking at a screen.
//!
//! Linear-light render with perspective, radial distortion, optical and motion
//! blur, colour crosstalk, glare, vignetting, shot and read noise, a tone curve,
//! luma sharpening and smeared 4:2:0 chroma, plus rolling-shutter mixing of two
//! consecutive display frames.

use lightdrop_codec::geom::Homography;
use lightdrop_codec::util::Rng;

#[derive(Clone, Debug)]
pub struct Camera {
    pub w: usize,
    pub h: usize,
    /// Share of the image the code spans on its tighter side.
    pub fill: f32,
    /// In-plane rotation, degrees.
    pub roll: f32,
    /// Perspective tilt, 0 is head-on. 0.2 makes the far edge about 20% shorter.
    pub tilt: (f32, f32),
    /// Radial distortion at the image corner, as a fraction of radius.
    pub barrel: f32,
    /// Optical blur, Gaussian sigma in pixels.
    pub blur: f32,
    /// Motion blur length in pixels.
    pub motion: f32,
    /// Hand shake between frames, pixels.
    pub shake: f32,
    /// Electrons at full white. Fewer means noisier.
    pub electrons: f32,
    /// Reflected light added to the screen, as a share of white.
    pub glare: f32,
    /// Colour crosstalk, 0 to 1.
    pub crosstalk: f32,
    /// Extra chroma smear from noise reduction, sigma in chroma pixels.
    pub chroma_blur: f32,
    pub sharpen: f32,
    pub exposure: f32,
    /// Share of the previous picture left behind by video noise reduction.
    pub ghost: f32,
}

impl Camera {
    /// A recent phone held about half a metre from a laptop.
    pub fn phone() -> Camera {
        Camera {
            w: 1920,
            h: 1080,
            fill: 0.88,
            roll: 1.5,
            tilt: (0.05, 0.03),
            barrel: 0.004,
            blur: 0.75,
            motion: 0.6,
            shake: 3.0,
            electrons: 6000.0,
            glare: 0.03,
            crosstalk: 0.18,
            chroma_blur: 0.5,
            sharpen: 0.5,
            exposure: 0.85,
            ghost: 0.0,
        }
    }

    /// Soft focus, more shake, more noise, a reflection on the screen.
    pub fn poor() -> Camera {
        Camera {
            fill: 0.75,
            roll: 5.0,
            tilt: (0.14, -0.1),
            barrel: 0.012,
            blur: 1.2,
            motion: 1.6,
            shake: 8.0,
            electrons: 1500.0,
            glare: 0.12,
            crosstalk: 0.3,
            chroma_blur: 1.0,
            sharpen: 0.8,
            ..Camera::phone()
        }
    }

    /// A bright screen in a dark room: whites clip and spill.
    pub fn hot() -> Camera {
        Camera { exposure: 1.7, blur: 1.1, glare: 0.06, ..Camera::phone() }
    }

    /// Heavy temporal noise reduction, as phones apply to dim video.
    pub fn ghosting() -> Camera {
        Camera { ghost: 0.3, electrons: 2000.0, chroma_blur: 1.0, ..Camera::phone() }
    }

    /// A 720p laptop webcam looking at a phone.
    pub fn webcam() -> Camera {
        Camera {
            w: 1280,
            h: 720,
            fill: 0.8,
            barrel: 0.02,
            blur: 0.9,
            electrons: 2000.0,
            ..Camera::phone()
        }
    }
}

impl Yuv {
    pub fn blend(&mut self, prev: &Yuv, k: f32) {
        for (a, b) in [(&mut self.y, &prev.y), (&mut self.u, &prev.u), (&mut self.v, &prev.v)] {
            for (a, b) in a.iter_mut().zip(b) {
                *a = (*a as f32 * (1.0 - k) + *b as f32 * k).round() as u8;
            }
        }
    }
}

pub struct Yuv {
    pub w: usize,
    pub h: usize,
    pub y: Vec<u8>,
    pub u: Vec<u8>,
    pub v: Vec<u8>,
}

/// A displayed frame: cell colours, or none before the code appears.
pub struct Shown<'a> {
    pub cells: &'a [u8],
    pub w: usize,
    pub h: usize,
}

const QUIET: f32 = 3.0;

impl Camera {
    pub fn pose(&self, cw: usize, ch: usize, rng: &mut Rng) -> Homography {
        let (w, h) = (self.w as f32, self.h as f32);
        let (cw, ch) = (cw as f32, ch as f32);
        let s = (w * self.fill / cw).min(h * self.fill / ch);
        let j = |r: &mut Rng, k: f32| (r.unit() * 2.0 - 1.0) * k;
        let a = (self.roll + j(rng, self.shake * 0.1)).to_radians();
        let (ox, oy) = (w / 2.0 + j(rng, self.shake), h / 2.0 + j(rng, self.shake));
        let (tx, ty) = (self.tilt.0 + j(rng, 0.004), self.tilt.1 + j(rng, 0.004));
        let pts: Vec<_> = [(0.0, 0.0), (cw, 0.0), (cw, ch), (0.0, ch)]
            .iter()
            .map(|&(x, y)| {
                let (u, v) = ((x - cw / 2.0) * s, (y - ch / 2.0) * s);
                let d = 1.0 + tx * u / (cw * s / 2.0) + ty * v / (ch * s / 2.0);
                let (u, v) = (u / d, v / d);
                (x, y, ox + u * a.cos() - v * a.sin(), oy + u * a.sin() + v * a.cos())
            })
            .collect();
        Homography::fit(&pts).unwrap()
    }

    /// `rows` gives, for each image row, the display frame it saw, the next one,
    /// and that next frame's share of the exposure.
    pub fn shoot(&self, shown: &[Shown], rows: &[(usize, usize, f32)], h: &Homography, rng: &mut Rng) -> Yuv {
        let (w, hh) = (self.w, self.h);
        let inv = invert(h);
        let mut lin = vec![0f32; w * hh * 3];
        let half = (w as f32 / 2.0, hh as f32 / 2.0);
        let rmax2 = half.0 * half.0 + half.1 * half.1;
        let light = |s: &Shown, x: f32, y: f32, c: usize| -> f32 {
            let (cw, ch) = (s.w as f32, s.h as f32);
            if x < -QUIET || y < -QUIET || x >= cw + QUIET || y >= ch + QUIET {
                0.02
            } else if x < 0.0 || y < 0.0 || x >= cw || y >= ch {
                1.0
            } else {
                let v = s.cells[y as usize * s.w + x as usize];
                if v >> c & 1 == 1 { 1.0 } else { 0.004 }
            }
        };
        const S: usize = 2;
        for (k, px) in lin.chunks_mut(3).enumerate() {
            let (ix, iy) = (k % w, k / w);
            let (a, b, m) = rows[iy];
            for sy in 0..S {
                for sx in 0..S {
                    let x = ix as f32 + (sx as f32 + 0.5) / S as f32;
                    let y = iy as f32 + (sy as f32 + 0.5) / S as f32;
                    let (dx, dy) = (x - half.0, y - half.1);
                    let f = 1.0 + self.barrel * (dx * dx + dy * dy) / rmax2;
                    let (cx, cy) = inv.map(half.0 + dx * f, half.1 + dy * f);
                    for (c, o) in px.iter_mut().enumerate() {
                        let mut v = 0.0;
                        if m < 1.0 {
                            v += (1.0 - m) * light(&shown[a], cx, cy, c);
                        }
                        if m > 0.0 {
                            v += m * light(&shown[b], cx, cy, c);
                        }
                        *o += v / (S * S) as f32;
                    }
                }
            }
        }
        let mut pl: Vec<Vec<f32>> = (0..3).map(|c| lin.iter().skip(c).step_by(3).copied().collect()).collect();
        for p in pl.iter_mut() {
            blur(p, w, hh, (self.blur * self.blur + self.motion * self.motion / 12.0).sqrt(), self.blur);
        }
        // Sensor: crosstalk, vignette, glare, noise, white balance, tone curve.
        let k = self.crosstalk;
        let mat = [
            [1.0 - k, k * 0.8, k * 0.2],
            [k * 0.5, 1.0 - k, k * 0.5],
            [k * 0.1, k * 0.9, 1.0 - k],
        ];
        let gain = [1.06, 1.0, 0.93];
        let mut rgb = vec![vec![0f32; w * hh]; 3];
        let noise: Vec<f32> = (0..65536).map(|_| rng.gauss()).collect();
        let tone: Vec<f32> = (0..=4096)
            .map(|i| ((i as f32 / 2048.0).powf(1.0 / 2.2) * 1.04 - 0.02).clamp(0.0, 1.0) * 255.0)
            .collect();
        for i in 0..w * hh {
            let (dx, dy) = ((i % w) as f32 - half.0, (i / w) as f32 - half.1);
            let vig = 1.0 - 0.25 * (dx * dx + dy * dy) / rmax2;
            let glare = self.glare * (1.0 + dx / half.0);
            let s = [pl[0][i], pl[1][i], pl[2][i]];
            for c in 0..3 {
                let l = (mat[c][0] * s[0] + mat[c][1] * s[1] + mat[c][2] * s[2] + glare) * vig * self.exposure;
                let e = l * self.electrons;
                let e = e + noise[(rng.next_u32() >> 16) as usize] * (e + 60.0).sqrt();
                let v = (e / self.electrons * gain[c]).max(0.0);
                rgb[c][i] = tone[((v * 2048.0) as usize).min(4096)];
            }
        }
        let mut y: Vec<f32> = (0..w * hh)
            .map(|i| 0.299 * rgb[0][i] + 0.587 * rgb[1][i] + 0.114 * rgb[2][i])
            .collect();
        let (cw, ch) = (w / 2, hh / 2);
        let mut u = vec![0f32; cw * ch];
        let mut v = vec![0f32; cw * ch];
        for j in 0..ch {
            for i in 0..cw {
                let (mut su, mut sv) = (0.0, 0.0);
                for (a, b) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let q = (2 * j + b) * w + 2 * i + a;
                    su += (rgb[2][q] - y[q]) * 0.564;
                    sv += (rgb[0][q] - y[q]) * 0.713;
                }
                u[j * cw + i] = 128.0 + su / 4.0;
                v[j * cw + i] = 128.0 + sv / 4.0;
            }
        }
        if self.chroma_blur > 0.0 {
            blur(&mut u, cw, ch, self.chroma_blur, self.chroma_blur);
            blur(&mut v, cw, ch, self.chroma_blur, self.chroma_blur);
        }
        if self.sharpen > 0.0 {
            let mut soft = y.clone();
            blur(&mut soft, w, hh, 1.0, 1.0);
            for (a, b) in y.iter_mut().zip(&soft) {
                *a += (*a - b) * self.sharpen;
            }
        }
        let q = |v: Vec<f32>| v.into_iter().map(|x| x.round().clamp(0.0, 255.0) as u8).collect();
        Yuv { w, h: hh, y: q(y), u: q(u), v: q(v) }
    }
}

fn invert(h: &Homography) -> Homography {
    let pts: Vec<_> = [(0.0, 0.0), (400.0, 0.0), (400.0, 300.0), (0.0, 300.0)]
        .iter()
        .map(|&(x, y)| {
            let p = h.map(x, y);
            (p.0, p.1, x, y)
        })
        .collect();
    Homography::fit(&pts).unwrap()
}

fn kernel(sigma: f32) -> Vec<f32> {
    let r = (sigma * 3.0).ceil().max(1.0) as i32;
    let mut k: Vec<f32> = (-r..=r).map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp()).collect();
    let s: f32 = k.iter().sum();
    k.iter_mut().for_each(|v| *v /= s);
    k
}

fn blur(p: &mut [f32], w: usize, h: usize, sx: f32, sy: f32) {
    if sx > 0.05 {
        let k = kernel(sx);
        let r = k.len() / 2;
        let mut row = vec![0f32; w + 2 * r];
        for line in p.chunks_mut(w) {
            for (i, v) in row.iter_mut().enumerate() {
                *v = line[(i as i32 - r as i32).clamp(0, w as i32 - 1) as usize];
            }
            for (i, o) in line.iter_mut().enumerate() {
                *o = k.iter().zip(&row[i..]).map(|(a, b)| a * b).sum();
            }
        }
    }
    if sy > 0.05 {
        let k = kernel(sy);
        let r = k.len() as i32 / 2;
        let src = p.to_vec();
        for (j, line) in p.chunks_mut(w).enumerate() {
            line.fill(0.0);
            for (n, g) in k.iter().enumerate() {
                let s = (j as i32 + n as i32 - r).clamp(0, h as i32 - 1) as usize;
                for (o, v) in line.iter_mut().zip(&src[s * w..]) {
                    *o += g * v;
                }
            }
        }
    }
}
