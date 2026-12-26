//! Camera frame in, packets out.
//!
//! Steps for each frame:
//! 1. find the four finders (or reuse the last position),
//! 2. follow the small markers to correct lens distortion and shake,
//! 3. sample every cell and normalise it against nearby black and white,
//! 4. run a linear equaliser that undoes blur, colour crosstalk and white
//!    balance, giving soft bits,
//! 5. LDPC-decode each tile and plane, keep packets whose CRC matches,
//! 6. retrain the equaliser from cells whose true colour is now known.

use crate::detect::{Detector, Finder};
use crate::geom::Homography;
use crate::layout::*;
use crate::ldpc::{Decoder, LLR_MAX, N};
use crate::packet::{is_valid, PACKET, RATE};
use crate::util::Rng;

/// A YUV 4:2:0 image. `cstep` is 1 for planar chroma and 2 for interleaved.
#[derive(Clone, Copy)]
pub struct Image<'a> {
    pub w: usize,
    pub h: usize,
    pub y: &'a [u8],
    pub ystride: usize,
    pub u: &'a [u8],
    pub v: &'a [u8],
    pub cstride: usize,
    pub cstep: usize,
}

#[inline]
fn bilinear(p: &[u8], stride: usize, step: usize, w: usize, h: usize, x: f32, y: f32) -> f32 {
    let x = (x - 0.5).clamp(0.0, (w - 2) as f32);
    let y = (y - 0.5).clamp(0.0, (h - 2) as f32);
    let (ix, iy) = (x as usize, y as usize);
    let (fx, fy) = (x - ix as f32, y - iy as f32);
    let i = iy * stride + ix * step;
    let (a, b) = (p[i] as f32, p[i + step] as f32);
    let (c, d) = (p[i + stride] as f32, p[i + stride + step] as f32);
    let t = a + (b - a) * fx;
    let u = c + (d - c) * fx;
    t + (u - t) * fy
}

impl Image<'_> {
    #[inline]
    fn luma(&self, x: f32, y: f32) -> f32 {
        bilinear(self.y, self.ystride, 1, self.w, self.h, x, y)
    }
    #[inline]
    fn chroma(&self, x: f32, y: f32) -> (f32, f32) {
        let (w, h) = (self.w / 2, self.h / 2);
        let (x, y) = (x * 0.5, y * 0.5);
        (
            bilinear(self.u, self.cstride, self.cstep, w, h, x, y),
            bilinear(self.v, self.cstride, self.cstep, w, h, x, y),
        )
    }
    fn contains(&self, p: (f32, f32)) -> bool {
        p.0 >= 0.0 && p.1 >= 0.0 && p.0 < self.w as f32 && p.1 < self.h as f32
    }
}

/// Luma neighbourhood is 5x5 without its corners, chroma 3x3.
const NY: usize = 21;
const NC: usize = 9;
const NF: usize = NY + 2 * NC + 1;

type Weights = [f32; NF];

struct Trainer {
    a: Box<[[f32; NF]; NF]>,
    b: [f32; NF],
    n: f32,
}

impl Trainer {
    fn new() -> Trainer {
        Trainer { a: Box::new([[0.0; NF]; NF]), b: [0.0; NF], n: 0.0 }
    }

    fn decay(&mut self, k: f32) {
        for r in self.a.iter_mut() {
            for v in r.iter_mut() {
                *v *= k;
            }
        }
        for v in self.b.iter_mut() {
            *v *= k;
        }
        self.n *= k;
    }

    #[inline]
    fn add(&mut self, x: &Weights, t: f32) {
        for i in 0..NF {
            let v = x[i];
            for (a, b) in self.a[i].iter_mut().zip(x) {
                *a += v * b;
            }
            self.b[i] += v * t;
        }
        self.n += 1.0;
    }

    /// Ridge regression by Cholesky factorisation.
    fn solve(&self) -> Option<Weights> {
        let ridge = 1e-3 * self.n + 0.05;
        let mut l = vec![[0f64; NF]; NF];
        for i in 0..NF {
            for j in 0..=i {
                let mut s = self.a[i][j] as f64;
                if i == j {
                    s += ridge as f64;
                }
                for k in 0..j {
                    s -= l[i][k] * l[j][k];
                }
                if i == j {
                    if s <= 0.0 {
                        return None;
                    }
                    l[i][i] = s.sqrt();
                } else {
                    l[i][j] = s / l[j][j];
                }
            }
        }
        let mut y = [0f64; NF];
        for i in 0..NF {
            let mut s = self.b[i] as f64;
            for k in 0..i {
                s -= l[i][k] * y[k];
            }
            y[i] = s / l[i][i];
        }
        let mut w = [0f32; NF];
        for i in (0..NF).rev() {
            let mut s = y[i];
            for k in i + 1..NF {
                s -= l[k][i] * w[k] as f64;
            }
            w[i] = (s / l[i][i]) as f32;
        }
        Some(w)
    }
}

/// What happened to the latest frame.
#[derive(Default, Clone, Debug)]
pub struct Report {
    /// The code was located.
    pub found: bool,
    pub mode: Option<Mode>,
    /// Finder centres in pixels, in the code's own order.
    pub quad: [(f32, f32); 4],
    /// Average camera pixels per cell.
    pub cell: f32,
    /// Codewords decoded and attempted, per plane.
    pub good: [u32; 3],
    pub tried: [u32; 3],
    /// Decoded per tile, one bit per plane.
    pub tiles: Vec<u8>,
    pub iterations: u32,
}

#[derive(Clone, Copy, Default)]
struct Node {
    ok: bool,
    dx: f32,
    dy: f32,
    black: f32,
    white: f32,
}

pub struct Receiver {
    detector: Detector,
    decoder: Decoder,
    order: Vec<(u8, u8)>,
    layout: Option<Layout>,
    pose: Option<Homography>,
    misses: u32,
    nodes: Vec<Node>,
    feat: [Vec<f32>; 3],
    soft: [Vec<f32>; 3],
    trainers: [Trainer; 3],
    weights: [Option<Weights>; 3],
    frames: u64,
    rng: Rng,
    pub report: Report,
}

impl Default for Receiver {
    fn default() -> Self {
        Receiver::new()
    }
}

impl Receiver {
    pub fn new() -> Receiver {
        Receiver {
            detector: Detector::default(),
            decoder: Decoder::new(RATE),
            order: tile_order(),
            layout: None,
            pose: None,
            misses: 0,
            nodes: vec![],
            feat: Default::default(),
            soft: Default::default(),
            trainers: [Trainer::new(), Trainer::new(), Trainer::new()],
            weights: [None; 3],
            frames: 0,
            rng: Rng::new(77),
            report: Report::default(),
        }
    }

    /// Processes one frame and calls `sink` for every valid packet.
    pub fn process(&mut self, img: &Image, mut sink: impl FnMut(&[u8])) {
        self.report = Report::default();
        self.frames += 1;
        let Some(h) = self.locate(img) else {
            self.misses += 1;
            if self.misses > 30 {
                self.pose = None;
            }
            return;
        };
        let h = self.follow_markers(img, h);
        let mode = self.layout.as_ref().unwrap().mode;
        self.report.found = true;
        self.report.mode = Some(mode);
        for (q, f) in self.report.quad.iter_mut().zip(mode.finders()) {
            *q = h.map(f.0, f.1);
        }
        let (r, d) = h.steps(mode.width() as f32 / 2.0, mode.height() as f32 / 2.0);
        self.report.cell = (r.0 * d.1 - r.1 * d.0).abs().sqrt();
        self.sample(img, &h);
        self.train_on_pilots();
        self.equalise();
        let good = self.decode(&mut sink);
        if good > 0 {
            self.pose = Some(h);
            self.misses = 0;
        } else {
            self.misses += 1;
        }
    }

    // ---- 1. Locating -----------------------------------------------------

    fn locate(&mut self, img: &Image) -> Option<Homography> {
        if let Some(h) = self.track(img) {
            return Some(h);
        }
        let scale = if img.w.min(img.h) >= 900 { 2 } else { 1 };
        let mut found = self.detector.find(img.y, img.ystride, img.w, img.h, scale);
        found.truncate(9);
        let quads = quads(&found);
        // Same grid as before, any rotation.
        if let Some(mode) = self.layout.as_ref().map(|l| l.mode) {
            let mut best = (0.0, None);
            for q in &quads {
                for r in 0..4 {
                    let s = self.score(img, mode, q, r);
                    if s.0 > best.0 {
                        best = s;
                    }
                }
            }
            if best.0 > 0.55 {
                return best.1;
            }
        }
        let mut best = (0.0, None, None);
        for q in &quads {
            let side = |a: usize, b: usize| (q[a].x - q[b].x).hypot(q[a].y - q[b].y);
            let module = q.iter().map(|f| f.module).sum::<f32>() / 4.0;
            // Tiles along a side, from its length in cells. Rotation makes the
            // measured module too long by up to 1.41.
            let range = |px: f32| {
                let n = |k: f32| (px / (module * 0.5 * k) + F as f32 - M as f32) / T as f32;
                let lo = (n(1.15) - 0.5).floor().max(MIN_TILES as f32) as usize;
                (lo, (n(0.66) + 0.5).ceil().min(MAX_TILES as f32) as usize)
            };
            let (a0, a1) = range((side(0, 1) + side(2, 3)) / 2.0);
            let (b0, b1) = range((side(1, 2) + side(3, 0)) / 2.0);
            for a in a0..=a1 {
                for b in b0..=b1 {
                    for r in 0..4 {
                        let (nx, ny) = if r % 2 == 0 { (a, b) } else { (b, a) };
                        for planes in 1..=MAX_PLANES {
                            let mode = Mode { nx, ny, planes };
                            let s = self.score(img, mode, q, r);
                            if s.0 > best.0 {
                                best = (s.0, s.1, Some(mode));
                            }
                        }
                    }
                }
            }
        }
        if best.0 < 0.5 {
            return None;
        }
        let mode = best.2.unwrap();
        if self.layout.as_ref().map(|l| l.mode) != Some(mode) {
            self.layout = Some(Layout::new(mode));
            self.trainers = [Trainer::new(), Trainer::new(), Trainer::new()];
            self.weights = [None; 3];
        }
        best.1
    }

    /// Follows the finders from their last known position. Cheaper than a full
    /// search, and it copes with blur or a finder leaving the picture.
    fn track(&self, img: &Image) -> Option<Homography> {
        let h = self.pose?;
        let mode = self.layout.as_ref()?.mode;
        if self.misses > 10 {
            return None;
        }
        let f = mode.finders();
        let moves = f.map(|c| search_finder(img, &h, c));
        let seen: Vec<_> = moves.iter().flatten().collect();
        if seen.len() < 2 {
            return None;
        }
        let n = seen.len() as f32;
        let mean = (seen.iter().map(|m| m.0).sum::<f32>() / n, seen.iter().map(|m| m.1).sum::<f32>() / n);
        let pts: Vec<_> = (0..4)
            .map(|i| {
                let (p, m) = (h.map(f[i].0, f[i].1), moves[i].unwrap_or(mean));
                (f[i].0, f[i].1, p.0 + m.0, p.1 + m.1)
            })
            .collect();
        let h = Homography::fit(&pts)?;
        (self.pilot_match(img, mode, &h) > 0.45).then_some(h)
    }

    fn score(&self, img: &Image, mode: Mode, q: &[Finder; 4], rot: usize) -> (f32, Option<Homography>) {
        let f = mode.finders();
        let pts: Vec<_> = (0..4)
            .map(|i| {
                let c = f[(i + rot) % 4];
                (c.0, c.1, q[i].x, q[i].y)
            })
            .collect();
        match Homography::fit(&pts) {
            Some(h) => (self.pilot_match(img, mode, &h), Some(h)),
            None => (0.0, None),
        }
    }

    /// Correlation between expected and seen luma over pilots near the corners.
    fn pilot_match(&self, img: &Image, mode: Mode, h: &Homography) -> f32 {
        let (mut n, mut sx, mut sy, mut sxx, mut syy, mut sxy) = (0f32, 0.0, 0.0, 0.0, 0.0, 0.0);
        let mut probe = |x: usize, y: usize| {
            let p = h.map(x as f32 + 0.5, y as f32 + 0.5);
            if !img.contains(p) {
                return;
            }
            let c = pilot_colour(mode.planes, x, y);
            let e = (c & 1) as f32 * 0.3 + (c >> 1 & 1) as f32 * 0.59 + (c >> 2) as f32 * 0.11;
            let v = img.luma(p.0, p.1);
            n += 1.0;
            sx += e;
            sy += v;
            sxx += e * e;
            syy += v * v;
            sxy += e * v;
        };
        let (w, hh) = (mode.width(), mode.height());
        for j in [0, mode.ny - 1] {
            for i in [0, mode.nx - 1] {
                for &(x, y) in &self.order[..PILOTS] {
                    let (x, y) = (i * T + x as usize, j * T + y as usize);
                    if (x.min(w - 1 - x) > F || y.min(hh - 1 - y) > F) && x.min(w - 1 - x).max(y.min(hh - 1 - y)) < T {
                        probe(x, y);
                    }
                }
            }
        }
        for k in F + 1..T {
            for d in 1..M {
                probe(w - d, k);
                probe(k, hh - d);
            }
        }
        if n < 60.0 {
            return 0.0;
        }
        let cov = sxy - sx * sy / n;
        let var = (sxx - sx * sx / n) * (syy - sy * sy / n);
        if var <= 0.0 {
            0.0
        } else {
            cov / var.sqrt()
        }
    }

    // ---- 2. Marker tracking ----------------------------------------------

    fn follow_markers(&mut self, img: &Image, h0: Homography) -> Homography {
        let layout = self.layout.as_ref().unwrap();
        let mode = layout.mode;
        let (cols, rows) = (mode.nx + 1, mode.ny + 1);
        let half = M as f32 / 2.0;
        self.nodes.clear();
        self.nodes.resize(cols * rows, Node::default());
        // Start at the corners, where the finders pin the pose, and work inwards
        // so each search starts from its neighbours' measured offset.
        let mut idx: Vec<(usize, usize)> =
            (0..rows).flat_map(|j| (0..cols).map(move |i| (i, j))).collect();
        idx.sort_by_key(|&(i, j)| i.min(cols - 1 - i) + j.min(rows - 1 - j));
        let mut pts = vec![];
        for (i, f) in mode.finders().iter().enumerate() {
            let (cx, cy) = [(0, 0), (cols - 1, 0), (cols - 1, rows - 1), (0, rows - 1)][i];
            let n = &mut self.nodes[cy * cols + cx];
            let mut m = [(0f32, 0f32); 2];
            for a in -2..=2i32 {
                for b in -2..=2i32 {
                    let r = a.abs().max(b.abs());
                    if r == 0 || (r == 2 && a.abs() == b.abs()) {
                        continue;
                    }
                    // Module centres: ring 1 is dark, ring 2 is light.
                    let p = h0.map(f.0 + a as f32 * 2.0, f.1 + b as f32 * 2.0);
                    let s = &mut m[(r == 2) as usize];
                    s.0 += img.luma(p.0, p.1);
                    s.1 += 1.0;
                }
            }
            n.black = m[0].0 / m[0].1;
            n.white = m[1].0 / m[1].1;
            n.ok = n.white - n.black > 12.0;
            let p = h0.map(f.0, f.1);
            pts.push((f.0, f.1, p.0, p.1));
        }
        for (i, j) in idx {
            if mode.is_corner(i, j) {
                continue;
            }
            let (cx, cy) = ((i * T) as f32 + half, (j * T) as f32 + half);
            let p = h0.map(cx, cy);
            let (mut gx, mut gy, mut gn) = (0.0, 0.0, 0.0);
            for b in j.saturating_sub(1)..=(j + 1).min(rows - 1) {
                for a in i.saturating_sub(1)..=(i + 1).min(cols - 1) {
                    let n = &self.nodes[b * cols + a];
                    if n.ok {
                        gx += n.dx;
                        gy += n.dy;
                        gn += 1.0;
                    }
                }
            }
            if gn > 0.0 {
                gx /= gn;
                gy /= gn;
            }
            let (ex, ey) = h0.steps(cx, cy);
            if let Some((dx, dy, black, white)) = search_marker(img, (p.0 + gx, p.1 + gy), ex, ey) {
                let n = &mut self.nodes[j * cols + i];
                *n = Node { ok: true, dx: gx + dx, dy: gy + dy, black, white };
                pts.push((cx, cy, p.0 + n.dx, p.1 + n.dy));
            }
        }
        let h = if pts.len() >= 8 { Homography::fit(&pts).unwrap_or(h0) } else { h0 };
        // Offsets become residuals of the refined pose.
        for j in 0..rows {
            for i in 0..cols {
                let n = &mut self.nodes[j * cols + i];
                let (cx, cy) = ((i * T) as f32 + half, (j * T) as f32 + half);
                let (a, b) = (h0.map(cx, cy), h.map(cx, cy));
                if n.ok {
                    n.dx += a.0 - b.0;
                    n.dy += a.1 - b.1;
                }
            }
        }
        // Fill unreadable markers from readable neighbours.
        for _ in 0..cols + rows {
            let prev = self.nodes.clone();
            let mut missing = false;
            for j in 0..rows {
                for i in 0..cols {
                    if prev[j * cols + i].ok {
                        continue;
                    }
                    let mut s = Node::default();
                    let mut c = 0.0;
                    for b in j.saturating_sub(1)..=(j + 1).min(rows - 1) {
                        for a in i.saturating_sub(1)..=(i + 1).min(cols - 1) {
                            let n = &prev[b * cols + a];
                            if n.ok {
                                s.dx += n.dx;
                                s.dy += n.dy;
                                s.black += n.black;
                                s.white += n.white;
                                c += 1.0;
                            }
                        }
                    }
                    if c > 0.0 {
                        self.nodes[j * cols + i] = Node {
                            ok: true,
                            dx: s.dx / c,
                            dy: s.dy / c,
                            black: s.black / c,
                            white: s.white / c,
                        };
                    } else {
                        missing = true;
                    }
                }
            }
            if !missing {
                break;
            }
        }
        h
    }

    // ---- 3. Sampling -----------------------------------------------------

    fn sample(&mut self, img: &Image, h: &Homography) {
        let layout = self.layout.as_ref().unwrap();
        let (w, hh) = (layout.w, layout.h);
        let cols = layout.mode.nx + 1;
        // Two cells of padding on every side keep the equaliser free of edge
        // cases.
        let pw = w + 4;
        for f in self.feat.iter_mut() {
            f.clear();
            f.resize(pw * (hh + 4), 0.0);
        }
        let g = h.0.map(|v| v as f32);
        let half = M as f32 / 2.0;
        // With big cells, averaging a few points inside each cuts noise.
        let spread = if self.report.cell > 4.5 { 0.2 } else { 0.0 };
        for y in 0..hh {
            let fy = ((y as f32 + 0.5 - half) / T as f32).max(0.0);
            let j = (fy as usize).min(layout.mode.ny - 1);
            let ty = fy - j as f32;
            let cy = y as f32 + 0.5;
            for i in 0..layout.mode.nx {
                let n = [
                    self.nodes[j * cols + i],
                    self.nodes[j * cols + i + 1],
                    self.nodes[(j + 1) * cols + i],
                    self.nodes[(j + 1) * cols + i + 1],
                ];
                let mix = |f: fn(&Node) -> f32| {
                    (
                        f(&n[0]) + (f(&n[2]) - f(&n[0])) * ty,
                        f(&n[1]) + (f(&n[3]) - f(&n[1])) * ty,
                    )
                };
                let dx = mix(|n| n.dx);
                let dy = mix(|n| n.dy);
                let bl = mix(|n| n.black);
                let wh = mix(|n| n.white);
                let x0 = if i == 0 { 0 } else { i * T + 2 };
                let x1 = if i + 1 == layout.mode.nx { w } else { (i + 1) * T + 2 };
                for x in x0..x1 {
                    let cx = x as f32 + 0.5;
                    let tx = (cx - half) / T as f32 - i as f32;
                    let d = 1.0 / (g[6] * cx + g[7] * cy + 1.0);
                    let px = (g[0] * cx + g[1] * cy + g[2]) * d + dx.0 + (dx.1 - dx.0) * tx;
                    let py = (g[3] * cx + g[4] * cy + g[5]) * d + dy.0 + (dy.1 - dy.0) * tx;
                    let b = bl.0 + (bl.1 - bl.0) * tx;
                    let k = 1.0 / (wh.0 + (wh.1 - wh.0) * tx - b).max(8.0);
                    let l = if spread > 0.0 {
                        let s = spread * self.report.cell;
                        0.25 * (img.luma(px - s, py - s)
                            + img.luma(px + s, py - s)
                            + img.luma(px - s, py + s)
                            + img.luma(px + s, py + s))
                    } else {
                        img.luma(px, py)
                    };
                    let (u, v) = img.chroma(px, py);
                    let o = (y + 2) * pw + x + 2;
                    self.feat[0][o] = (l - b) * k - 0.5;
                    self.feat[1][o] = (u - 128.0) * k;
                    self.feat[2][o] = (v - 128.0) * k;
                }
            }
        }
    }

    // ---- 4 and 6. Equaliser ----------------------------------------------

    fn offsets(pw: usize) -> [(usize, isize); NF - 1] {
        let mut o = [(0usize, 0isize); NF - 1];
        let mut n = 0;
        for dy in -2..=2isize {
            for dx in -2..=2isize {
                if dx.abs() + dy.abs() < 4 {
                    o[n] = (0, dy * pw as isize + dx);
                    n += 1;
                }
            }
        }
        for c in 1..=2 {
            for dy in -1..=1isize {
                for dx in -1..=1isize {
                    o[n] = (c, dy * pw as isize + dx);
                    n += 1;
                }
            }
        }
        o
    }

    #[inline]
    fn gather(feat: &[Vec<f32>; 3], off: &[(usize, isize); NF - 1], at: usize) -> Weights {
        let mut x = [1f32; NF];
        for (v, (p, o)) in x.iter_mut().zip(off) {
            *v = feat[*p][(at as isize + o) as usize];
        }
        x
    }

    fn train_on_pilots(&mut self) {
        let layout = self.layout.as_ref().unwrap();
        let w = layout.w;
        let pw = w + 4;
        let planes = layout.mode.planes;
        let off = Self::offsets(pw);
        // Until training settles, use every pilot; afterwards a rotating sample.
        let settled = self.trainers[0].n > 4000.0;
        let step = if settled { 6 } else { 1 };
        for t in self.trainers[..planes].iter_mut() {
            t.decay(if settled { 0.85 } else { 0.7 });
        }
        for &c in layout.pilots.iter().skip(self.frames as usize % step).step_by(step) {
            let c = c as usize;
            let x = Self::gather(&self.feat, &off, (c / w + 2) * pw + c % w + 2);
            for (p, t) in self.trainers[..planes].iter_mut().enumerate() {
                t.add(&x, plane_bit(planes, layout.fixed[c], p) as f32 * 2.0 - 1.0);
            }
        }
        for p in 0..planes {
            if let Some(s) = self.trainers[p].solve() {
                self.weights[p] = Some(s);
            }
        }
    }

    fn equalise(&mut self) {
        let layout = self.layout.as_ref().unwrap();
        let (w, h) = (layout.w, layout.h);
        let pw = w + 4;
        let off = Self::offsets(pw);
        for p in 0..layout.mode.planes {
            let Some(wt) = &self.weights[p] else { continue };
            let out = &mut self.soft[p];
            out.resize(w * h, 0.0);
            for y in 0..h {
                let row = &mut out[y * w..(y + 1) * w];
                row.fill(wt[NF - 1]);
                let base = ((y + 2) * pw + 2) as isize;
                for (k, (c, o)) in off.iter().enumerate() {
                    let s = (base + o) as usize;
                    let g = wt[k];
                    for (r, v) in row.iter_mut().zip(&self.feat[*c][s..s + w]) {
                        *r += g * v;
                    }
                }
            }
        }
    }

    // ---- 5. Decoding -----------------------------------------------------

    fn decode(&mut self, sink: &mut impl FnMut(&[u8])) -> u32 {
        let layout = self.layout.as_ref().unwrap();
        let mode = layout.mode;
        let w = layout.w;
        let pw = w + 4;
        let off = Self::offsets(pw);
        let mut total = 0;
        self.report.tiles = vec![0; mode.tiles()];
        let mut llr = [0i16; N];
        for t in 0..mode.tiles() {
            for p in 0..mode.planes {
                if self.weights[p].is_none() {
                    continue;
                }
                let sc = &layout.scramble[t * mode.planes + p];
                llr.fill(0);
                let soft = &self.soft[p];
                let mut mag = 0.0;
                layout.for_data(t, |bit, c| {
                    // Positive soft value means bit 1; LLR sign is the reverse.
                    let v = soft[c];
                    mag += v.abs();
                    let v = if sc[bit] == 1 { v } else { -v };
                    llr[bit] = (v * 80.0) as i16;
                });
                self.report.tried[p] += 1;
                if mag < 0.2 * N as f32 {
                    continue;
                }
                for v in llr.iter_mut() {
                    *v = (*v).clamp(-LLR_MAX, LLR_MAX);
                }
                // Bits past the last whole byte are always zero.
                for v in &mut llr[PACKET * 8..self.decoder.code().k()] {
                    *v = LLR_MAX;
                }
                let Some((bits, it)) = self.decoder.decode(&llr, 14) else { continue };
                self.report.iterations += it as u32;
                let mut pk = [0u8; PACKET];
                for (i, b) in pk.iter_mut().enumerate() {
                    *b = bits[i * 8..i * 8 + 8].iter().fold(0, |a, v| a << 1 | v);
                }
                if !is_valid(&pk) {
                    continue;
                }
                total += 1;
                self.report.good[p] += 1;
                self.report.tiles[t] |= 1 << p;
                sink(&pk);
                // Every cell of this tile is now known for this plane.
                let start = self.rng.below(24) as usize;
                let trainer = &mut self.trainers[p];
                for bit in (start..N).step_by(24) {
                    let (x, y) = self.order[PILOTS + bit];
                    let (x, y) =
                        (t % mode.nx * T + x as usize, t / mode.nx * T + y as usize);
                    if layout.fixed[y * w + x] != DATA {
                        continue;
                    }
                    let f = Self::gather(&self.feat, &off, (y + 2) * pw + x + 2);
                    trainer.add(&f, (bits[bit] ^ sc[bit]) as f32 * 2.0 - 1.0);
                }
            }
        }
        total
    }
}

/// Looks for the finder centred on cell `c` near where `h` puts it. Returns how
/// far it moved, in pixels.
fn search_finder(img: &Image, h: &Homography, c: (f32, f32)) -> Option<(f32, f32)> {
    let p = h.map(c.0, c.1);
    let (ex, ey) = h.steps(c.0, c.1);
    let corr = |a: f32, b: f32| {
        let (ox, oy) = (p.0 + ex.0 * a + ey.0 * b, p.1 + ex.1 * a + ey.1 * b);
        let (mut light, mut dark, mut sq) = (0.0, 0.0, 0.0);
        for j in -3..=3i32 {
            for i in -3..=3i32 {
                let (u, v) = (i as f32 * 2.0, j as f32 * 2.0);
                let s = img.luma(ox + ex.0 * u + ey.0 * v, oy + ex.1 * u + ey.1 * v);
                sq += s * s;
                if i.abs().max(j.abs()) == 2 {
                    light += s;
                } else {
                    dark += s;
                }
            }
        }
        // 16 light modules of 49.
        let mean = (light + dark) / 49.0;
        let var = sq / 49.0 - mean * mean;
        if var < 16.0 {
            return 0.0;
        }
        (light - 16.0 * mean) / 49.0 / (var * (16.0 * 33.0 / 2401.0)).sqrt()
    };
    let r = 8.0 * (ex.0.abs() + ex.1.abs()).max(ey.0.abs() + ey.1.abs());
    if p.0 < r || p.1 < r || p.0 > img.w as f32 - r || p.1 > img.h as f32 - r {
        return None;
    }
    let mut best = (0.45, 0.0, 0.0);
    for j in -7..=7 {
        for i in -7..=7 {
            let r = corr(i as f32, j as f32);
            if r > best.0 {
                best = (r, i as f32, j as f32);
            }
        }
    }
    let mut step = 1.0;
    while step > 0.1 {
        step *= 0.5;
        let (_, a0, b0) = best;
        for (i, j) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (1, -1), (-1, 1)] {
            let (a, b) = (a0 + i as f32 * step, b0 + j as f32 * step);
            let r = corr(a, b);
            if r > best.0 {
                best = (r, a, b);
            }
        }
    }
    let (r, a, b) = best;
    (r > 0.65).then_some((ex.0 * a + ey.0 * b, ex.1 * a + ey.1 * b))
}

/// Looks for a marker near `c`. Returns its offset and local black and white.
fn search_marker(
    img: &Image,
    c: (f32, f32),
    ex: (f32, f32),
    ey: (f32, f32),
) -> Option<(f32, f32, f32, f32)> {
    let corr = |a: f32, b: f32| {
        let (ox, oy) = (c.0 + ex.0 * a + ey.0 * b, c.1 + ex.1 * a + ey.1 * b);
        let (mut dark, mut light, mut sq) = (0.0, 0.0, 0.0);
        for j in 0..M {
            for i in 0..M {
                let (u, v) = (i as f32 - 2.0, j as f32 - 2.0);
                let s = img.luma(ox + ex.0 * u + ey.0 * v, oy + ex.1 * u + ey.1 * v);
                sq += s * s;
                if marker_colour(i, j) == WHITE {
                    light += s;
                } else {
                    dark += s;
                }
            }
        }
        // 8 light cells, 17 dark ones.
        let mean = (dark + light) / 25.0;
        let var = sq / 25.0 - mean * mean;
        let cov = (light - 8.0 * mean) / 25.0;
        let r = if var > 4.0 { cov / (var * (8.0 * 17.0 / 625.0)).sqrt() } else { 0.0 };
        (r, dark / 17.0, light / 8.0)
    };
    let margin = 4.0 * (ex.0.abs() + ex.1.abs() + ey.0.abs() + ey.1.abs());
    if c.0 < margin || c.1 < margin || c.0 > img.w as f32 - margin || c.1 > img.h as f32 - margin {
        return None;
    }
    let mut best = (0.3, 0.0, 0.0);
    let mut step = 0.4;
    for j in -4..=4 {
        for i in -4..=4 {
            let (a, b) = (i as f32 * step, j as f32 * step);
            let r = corr(a, b).0;
            if r > best.0 {
                best = (r, a, b);
            }
        }
    }
    while step > 0.06 {
        step *= 0.5;
        let (_, a0, b0) = best;
        for (i, j) in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (1, -1), (-1, 1)] {
            let (a, b) = (a0 + i as f32 * step, b0 + j as f32 * step);
            let r = corr(a, b).0;
            if r > best.0 {
                best = (r, a, b);
            }
        }
    }
    let (r, a, b) = best;
    let (_, dark, light) = corr(a, b);
    if r < 0.6 || light - dark < 10.0 {
        return None;
    }
    // Stretch the blurred contrast of the thin marker rings towards the true
    // levels; the equaliser absorbs whatever remains.
    Some((ex.0 * a + ey.0 * b, ex.1 * a + ey.1 * b, dark, light))
}

/// Plausible sets of four finders, best first, each in clockwise order.
fn quads(f: &[Finder]) -> Vec<[Finder; 4]> {
    let n = f.len();
    let mut out: Vec<(f32, [Finder; 4])> = vec![];
    for a in 0..n {
        for b in a + 1..n {
            for c in b + 1..n {
                for d in c + 1..n {
                    let mut q = [f[a], f[b], f[c], f[d]];
                    let max = q.iter().map(|v| v.module).fold(0.0, f32::max);
                    let min = q.iter().map(|v| v.module).fold(f32::MAX, f32::min);
                    if max > min * 2.6 {
                        continue;
                    }
                    let cx = q.iter().map(|v| v.x).sum::<f32>() / 4.0;
                    let cy = q.iter().map(|v| v.y).sum::<f32>() / 4.0;
                    q.sort_by(|p, r| {
                        (p.y - cy).atan2(p.x - cx).total_cmp(&(r.y - cy).atan2(r.x - cx))
                    });
                    let cross = |i: usize| {
                        let (p, r, s) = (q[i], q[(i + 1) % 4], q[(i + 2) % 4]);
                        (r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)
                    };
                    let side = |i: usize| {
                        let (p, r) = (q[i], q[(i + 1) % 4]);
                        (p.x - r.x).hypot(p.y - r.y)
                    };
                    if (0..4).any(|i| cross(i) <= 0.0 || side(i) < 10.0 * max) {
                        continue;
                    }
                    let skew = |a: f32, b: f32| a.max(b) / a.min(b);
                    if skew(side(0), side(2)) > 2.4 || skew(side(1), side(3)) > 2.4 {
                        continue;
                    }
                    let area = cross(0) + cross(2);
                    let hits: u32 = q.iter().map(|v| v.hits).min().unwrap();
                    out.push((area * (1.0 + hits.min(8) as f32), q));
                }
            }
        }
    }
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out.truncate(6);
    out.into_iter().map(|v| v.1).collect()
}
