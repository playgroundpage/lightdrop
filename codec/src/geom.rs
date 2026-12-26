//! Projective mapping from cell coordinates to image pixels.

#[derive(Clone, Copy, Debug)]
pub struct Homography(pub [f64; 8]);

impl Homography {
    #[inline]
    pub fn map(&self, x: f32, y: f32) -> (f32, f32) {
        let h = &self.0;
        let (x, y) = (x as f64, y as f64);
        let d = 1.0 / (h[6] * x + h[7] * y + 1.0);
        (
            ((h[0] * x + h[1] * y + h[2]) * d) as f32,
            ((h[3] * x + h[4] * y + h[5]) * d) as f32,
        )
    }

    /// Pixel step for one cell right and one cell down at a point.
    pub fn steps(&self, x: f32, y: f32) -> ((f32, f32), (f32, f32)) {
        let a = self.map(x - 0.5, y);
        let b = self.map(x + 0.5, y);
        let c = self.map(x, y - 0.5);
        let d = self.map(x, y + 0.5);
        ((b.0 - a.0, b.1 - a.1), (d.0 - c.0, d.1 - c.1))
    }

    /// Least-squares fit to (cell x, cell y, pixel x, pixel y) pairs.
    pub fn fit(pts: &[(f32, f32, f32, f32)]) -> Option<Homography> {
        if pts.len() < 4 {
            return None;
        }
        // Normalise both sides so the system is well conditioned.
        let n = pts.len() as f64;
        let norm = |f: &dyn Fn(&(f32, f32, f32, f32)) -> (f32, f32)| {
            let (mut mx, mut my) = (0.0, 0.0);
            for p in pts {
                let q = f(p);
                mx += q.0 as f64;
                my += q.1 as f64;
            }
            let (mx, my) = (mx / n, my / n);
            let s = pts
                .iter()
                .map(|p| {
                    let q = f(p);
                    (q.0 as f64 - mx).abs() + (q.1 as f64 - my).abs()
                })
                .sum::<f64>()
                / n;
            (mx, my, 1.0 / s.max(1e-9))
        };
        let (ax, ay, sa) = norm(&|p| (p.0, p.1));
        let (bx, by, sb) = norm(&|p| (p.2, p.3));
        let mut a = [[0f64; 9]; 8];
        for p in pts {
            let (x, y) = ((p.0 as f64 - ax) * sa, (p.1 as f64 - ay) * sa);
            let (u, v) = ((p.2 as f64 - bx) * sb, (p.3 as f64 - by) * sb);
            for (row, t) in [
                ([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y], u),
                ([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y], v),
            ] {
                for i in 0..8 {
                    for j in 0..8 {
                        a[i][j] += row[i] * row[j];
                    }
                    a[i][8] += row[i] * t;
                }
            }
        }
        let s = solve(&mut a)?;
        // Undo the normalisation: B^-1 * S * A.
        let m = [[s[0], s[1], s[2]], [s[3], s[4], s[5]], [s[6], s[7], 1.0]];
        let na = [[sa, 0.0, -ax * sa], [0.0, sa, -ay * sa], [0.0, 0.0, 1.0]];
        let nb = [[1.0 / sb, 0.0, bx], [0.0, 1.0 / sb, by], [0.0, 0.0, 1.0]];
        let r = mul(&nb, &mul(&m, &na));
        let w = r[2][2];
        if w.abs() < 1e-12 {
            return None;
        }
        Some(Homography([
            r[0][0] / w, r[0][1] / w, r[0][2] / w, r[1][0] / w, r[1][1] / w, r[1][2] / w,
            r[2][0] / w, r[2][1] / w,
        ]))
    }
}

fn mul(a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> [[f64; 3]; 3] {
    let mut r = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            r[i][j] = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    r
}

fn solve(a: &mut [[f64; 9]; 8]) -> Option<[f64; 8]> {
    for c in 0..8 {
        let p = (c..8).max_by(|&i, &j| a[i][c].abs().total_cmp(&a[j][c].abs()))?;
        if a[p][c].abs() < 1e-12 {
            return None;
        }
        a.swap(p, c);
        for i in 0..8 {
            if i != c {
                let f = a[i][c] / a[c][c];
                for j in c..9 {
                    a[i][j] -= f * a[c][j];
                }
            }
        }
    }
    let mut r = [0.0; 8];
    for i in 0..8 {
        r[i] = a[i][8] / a[i][i];
    }
    Some(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_a_projection() {
        let h = Homography([4.1, 0.3, 200.0, -0.2, 3.9, 90.0, 1e-4, -2e-4]);
        let mut pts = vec![];
        for (x, y) in [(0.0, 0.0), (300.0, 5.0), (290.0, 200.0), (7.0, 190.0), (100.0, 80.0)] {
            let p = h.map(x, y);
            pts.push((x, y, p.0, p.1));
        }
        for n in [4, 5] {
            let g = Homography::fit(&pts[..n]).unwrap();
            let (a, b) = (g.map(123.0, 45.0), h.map(123.0, 45.0));
            assert!((a.0 - b.0).abs() < 0.02 && (a.1 - b.1).abs() < 0.02);
        }
    }
}
