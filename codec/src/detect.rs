//! Finds the four corner finder patterns in the luma plane.

/// A finder candidate, in full-resolution pixels.
#[derive(Clone, Copy, Debug)]
pub struct Finder {
    pub x: f32,
    pub y: f32,
    /// Width of one finder module (two cells) in pixels.
    pub module: f32,
    pub hits: u32,
}

#[derive(Default)]
pub struct Detector {
    small: Vec<u8>,
    bin: Vec<u8>,
    integral: Vec<u32>,
}

impl Detector {
    /// `scale` is the reduction applied before searching: 1 or 2.
    pub fn find(&mut self, y: &[u8], stride: usize, w: usize, h: usize, scale: usize) -> Vec<Finder> {
        let (sw, sh) = (w / scale, h / scale);
        self.small.resize(sw * sh, 0);
        for j in 0..sh {
            let out = &mut self.small[j * sw..(j + 1) * sw];
            if scale == 1 {
                out.copy_from_slice(&y[j * stride..j * stride + sw]);
            } else {
                let a = &y[2 * j * stride..2 * j * stride + 2 * sw];
                let b = &y[(2 * j + 1) * stride..(2 * j + 1) * stride + 2 * sw];
                for i in 0..sw {
                    out[i] = ((a[2 * i] as u16
                        + a[2 * i + 1] as u16
                        + b[2 * i] as u16
                        + b[2 * i + 1] as u16
                        + 2)
                        >> 2) as u8;
                }
            }
        }
        self.binarise(sw, sh);
        let mut found: Vec<Finder> = vec![];
        for j in (0..sh).step_by(2) {
            self.scan_row(sw, sh, j, &mut found);
        }
        for f in found.iter_mut() {
            f.x *= scale as f32;
            f.y *= scale as f32;
            f.module *= scale as f32;
        }
        found.sort_by(|a, b| (b.hits as f32 * b.module).total_cmp(&(a.hits as f32 * a.module)));
        found
    }

    /// Local mean threshold. The mean is taken per 16 px block over 5x5 blocks.
    fn binarise(&mut self, w: usize, h: usize) {
        const B: usize = 16;
        let (bw, bh) = (w.div_ceil(B), h.div_ceil(B));
        self.integral.clear();
        self.integral.resize((bw + 1) * (bh + 1), 0);
        let mut row = vec![0u32; bw];
        for bj in 0..bh {
            row.fill(0);
            let y1 = ((bj + 1) * B).min(h);
            for j in bj * B..y1 {
                for (s, c) in row.iter_mut().zip(self.small[j * w..(j + 1) * w].chunks(B)) {
                    *s += c.iter().map(|v| *v as u32).sum::<u32>();
                }
            }
            let mut acc = 0;
            for bi in 0..bw {
                let n = (((bi + 1) * B).min(w) - bi * B) * (y1 - bj * B);
                acc += row[bi] * 16 / n as u32;
                self.integral[(bj + 1) * (bw + 1) + bi + 1] =
                    self.integral[bj * (bw + 1) + bi + 1] + acc;
            }
        }
        self.bin.resize(w * h, 0);
        for bj in 0..bh {
            let (r0, r1) = (bj.saturating_sub(2), (bj + 3).min(bh));
            for bi in 0..bw {
                let (c0, c1) = (bi.saturating_sub(2), (bi + 3).min(bw));
                let at = |r: usize, c: usize| self.integral[r * (bw + 1) + c];
                let s = at(r1, c1) + at(r0, c0) - at(r0, c1) - at(r1, c0);
                let t = (s / (16 * ((r1 - r0) * (c1 - c0)) as u32)) as u8;
                for j in bj * B..((bj + 1) * B).min(h) {
                    let x1 = ((bi + 1) * B).min(w);
                    let src = &self.small[j * w + bi * B..j * w + x1];
                    let dst = &mut self.bin[j * w + bi * B..j * w + x1];
                    for (d, s) in dst.iter_mut().zip(src) {
                        *d = (*s < t) as u8;
                    }
                }
            }
        }
    }

    fn scan_row(&self, w: usize, h: usize, j: usize, found: &mut Vec<Finder>) {
        let row = &self.bin[j * w..(j + 1) * w];
        // Lengths of the last five runs, ending with a dark one.
        let mut runs = [0usize; 5];
        let mut cur = row[0];
        let mut len = 0;
        for i in 0..=w {
            let v = if i < w { row[i] } else { 2 };
            if v == cur {
                len += 1;
                continue;
            }
            runs.rotate_left(1);
            runs[4] = len;
            if cur == 1 && ratio_ok(&runs, 0.5) {
                let total: usize = runs.iter().sum();
                let cx = i as f32 - runs[4] as f32 - runs[3] as f32 - runs[2] as f32 / 2.0;
                self.confirm(w, h, cx, j, total as f32 / 7.0, found);
            }
            cur = v;
            len = 1;
        }
    }

    fn confirm(&self, w: usize, h: usize, cx: f32, j: usize, m: f32, found: &mut Vec<Finder>) {
        let Some((cy, mv)) = self.cross(w, h, cx as usize, j, (0, 1), m) else { return };
        let Some((cx, mh)) = self.cross(w, h, cx as usize, cy as usize, (1, 0), m) else { return };
        if self.cross(w, h, cx as usize, cy as usize, (1, 1), m).is_none() {
            return;
        }
        let module = (mv + mh) / 2.0;
        for f in found.iter_mut() {
            if (f.x - cx).abs() < module * 2.0 && (f.y - cy).abs() < module * 2.0 {
                let n = f.hits as f32;
                f.x = (f.x * n + cx) / (n + 1.0);
                f.y = (f.y * n + cy) / (n + 1.0);
                f.module = (f.module * n + module) / (n + 1.0);
                f.hits += 1;
                return;
            }
        }
        found.push(Finder { x: cx, y: cy, module, hits: 1 });
    }

    /// Walks out from a centre along a direction checking 1:1:3:1:1. Returns the
    /// refined centre on the axis walked, and the module size.
    fn cross(&self, w: usize, h: usize, x: usize, y: usize, d: (i32, i32), m: f32) -> Option<(f32, f32)> {
        let at = |k: i32| {
            let (px, py) = (x as i32 + d.0 * k, y as i32 + d.1 * k);
            if px < 0 || py < 0 || px >= w as i32 || py >= h as i32 {
                2
            } else {
                self.bin[py as usize * w + px as usize]
            }
        };
        if at(0) != 1 {
            return None;
        }
        let limit = (m * 6.0) as i32 + 4;
        let mut runs = [0usize; 5];
        let mut ends = [0i32; 2];
        for (side, dir) in [(0usize, -1i32), (1, 1)] {
            let mut k = dir;
            for (step, want) in [1u8, 0, 1].into_iter().enumerate() {
                let start = k;
                while at(k) == want && k.abs() <= limit {
                    k += dir;
                }
                let n = (k - start).unsigned_abs() as usize;
                match (step, side) {
                    (0, _) => {
                        runs[2] += n;
                        ends[side] = k;
                    }
                    (s, 0) => runs[2 - s] = n,
                    (s, _) => runs[2 + s] = n,
                }
            }
        }
        runs[2] += 1;
        let total: usize = runs.iter().sum();
        let module = total as f32 / 7.0;
        let diagonal = d.0 != 0 && d.1 != 0;
        if !ratio_ok(&runs, if diagonal { 0.8 } else { 0.55 }) || module > m * 1.7 || module < m * 0.55 {
            return None;
        }
        let mid = (ends[0] + ends[1]) as f32 / 2.0 + 0.5;
        let base = if d.0 != 0 { x } else { y };
        Some((base as f32 + mid, module))
    }
}

fn ratio_ok(r: &[usize; 5], tol: f32) -> bool {
    if r.iter().any(|v| *v == 0) {
        return false;
    }
    let total: usize = r.iter().sum();
    if total < 14 {
        return false;
    }
    let m = total as f32 / 7.0;
    let t = m * tol + 0.4;
    (r[0] as f32 - m).abs() < t
        && (r[1] as f32 - m).abs() < t
        && (r[2] as f32 - 3.0 * m).abs() < 1.8 * t
        && (r[3] as f32 - m).abs() < t
        && (r[4] as f32 - m).abs() < t
}
