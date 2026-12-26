//! Quasi-cyclic LDPC code from IEEE 802.11n (n = 1944, Z = 81).
//!
//! Encoding uses the dual-diagonal parity structure. Decoding is layered
//! normalised min-sum on 16-bit integers, laid out so the inner loops run
//! across the 81 lifted copies and vectorise.

pub const N: usize = 1944;
pub const Z: usize = 81;
const COLS: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    R23,
    R34,
    R56,
}

#[rustfmt::skip]
const H23: [[i8; COLS]; 8] = [
    [61,75, 4,63,56,-1,-1,-1,-1,-1,-1, 8,-1, 2,17,25, 1, 0,-1,-1,-1,-1,-1,-1],
    [56,74,77,20,-1,-1,-1,64,24, 4,67,-1, 7,-1,-1,-1,-1, 0, 0,-1,-1,-1,-1,-1],
    [28,21,68,10, 7,14,65,-1,-1,-1,23,-1,-1,-1,75,-1,-1,-1, 0, 0,-1,-1,-1,-1],
    [48,38,43,78,76,-1,-1,-1,-1, 5,36,-1,15,72,-1,-1,-1,-1,-1, 0, 0,-1,-1,-1],
    [40, 2,53,25,-1,52,62,-1,20,-1,-1,44,-1,-1,-1,-1, 0,-1,-1,-1, 0, 0,-1,-1],
    [69,23,64,10,22,-1,21,-1,-1,-1,-1,-1,68,23,29,-1,-1,-1,-1,-1,-1, 0, 0,-1],
    [12, 0,68,20,55,61,-1,40,-1,-1,-1,52,-1,-1,-1,44,-1,-1,-1,-1,-1,-1, 0, 0],
    [58, 8,34,64,78,-1,-1,11,78,24,-1,-1,-1,-1,-1,58, 1,-1,-1,-1,-1,-1,-1, 0],
];

#[rustfmt::skip]
const H34: [[i8; COLS]; 6] = [
    [48,29,28,39, 9,61,-1,-1,-1,63,45,80,-1,-1,-1,37,32,22, 1, 0,-1,-1,-1,-1],
    [ 4,49,42,48,11,30,-1,-1,-1,49,17,41,37,15,-1,54,-1,-1,-1, 0, 0,-1,-1,-1],
    [35,76,78,51,37,35,21,-1,17,64,-1,-1,-1,59, 7,-1,-1,32,-1,-1, 0, 0,-1,-1],
    [ 9,65,44, 9,54,56,73,34,42,-1,-1,-1,35,-1,-1,-1,46,39, 0,-1,-1, 0, 0,-1],
    [ 3,62, 7,80,68,26,-1,80,55,-1,36,-1,26,-1, 9,-1,72,-1,-1,-1,-1,-1, 0, 0],
    [26,75,33,21,69,59, 3,38,-1,-1,-1,35,-1,62,36,26,-1,-1, 1,-1,-1,-1,-1, 0],
];

#[rustfmt::skip]
const H56: [[i8; COLS]; 4] = [
    [13,48,80,66, 4,74, 7,30,76,52,37,60,-1,49,73,31,74,73,23,-1, 1, 0,-1,-1],
    [69,63,74,56,64,77,57,65, 6,16,51,-1,64,-1,68, 9,48,62,54,27,-1, 0, 0,-1],
    [51,15, 0,80,24,25,42,54,44,71,71, 9,67,35,-1,58,-1,29,-1,53, 0,-1, 0, 0],
    [16,29,36,41,44,56,59,37,50,24,-1,65, 4,65,52,-1, 4,-1,73,52, 1,-1,-1, 0],
];

pub struct Code {
    /// Per layer: (column block, shift).
    rows: Vec<Vec<(usize, usize)>>,
    /// Information columns.
    kb: usize,
}

impl Code {
    pub fn new(rate: Rate) -> Code {
        let m: Vec<&[i8; COLS]> = match rate {
            Rate::R23 => H23.iter().collect(),
            Rate::R34 => H34.iter().collect(),
            Rate::R56 => H56.iter().collect(),
        };
        let rows = m
            .iter()
            .map(|r| {
                r.iter()
                    .enumerate()
                    .filter(|(_, s)| **s >= 0)
                    .map(|(c, s)| (c, *s as usize))
                    .collect()
            })
            .collect::<Vec<Vec<_>>>();
        let kb = COLS - m.len();
        Code { rows, kb }
    }

    /// Information bits per codeword.
    pub fn k(&self) -> usize {
        self.kb * Z
    }

    /// `word[..k]` holds information bits (0/1); fills in the parity bits.
    pub fn encode(&self, word: &mut [u8]) {
        assert_eq!(word.len(), N);
        let m = self.rows.len();
        let mut lam = vec![[0u8; Z]; m];
        for (i, row) in self.rows.iter().enumerate() {
            for &(c, s) in row.iter().filter(|(c, _)| *c < self.kb) {
                let u = &word[c * Z..(c + 1) * Z];
                for z in 0..Z {
                    lam[i][z] ^= u[(z + s) % Z];
                }
            }
        }
        // The first parity column appears three times: twice with the same
        // shift (cancels) and once with shift 0.
        let mut p0 = [0u8; Z];
        for l in &lam {
            for z in 0..Z {
                p0[z] ^= l[z];
            }
        }
        word[self.kb * Z..(self.kb + 1) * Z].copy_from_slice(&p0);
        let mut prev = [0u8; Z];
        for i in 0..m - 1 {
            let shift = self.rows[i].iter().find(|(c, _)| *c == self.kb).map(|x| x.1);
            let mut p = lam[i];
            for z in 0..Z {
                p[z] ^= prev[z];
                if let Some(s) = shift {
                    p[z] ^= p0[(z + s) % Z];
                }
            }
            let c = self.kb + 1 + i;
            word[c * Z..(c + 1) * Z].copy_from_slice(&p);
            prev = p;
        }
    }

    pub fn check(&self, word: &[u8]) -> bool {
        self.rows.iter().all(|row| {
            let mut acc = [0u8; Z];
            for &(c, s) in row {
                let (tail, head) = word[c * Z..(c + 1) * Z].split_at(s);
                for (a, b) in acc[..Z - s].iter_mut().zip(head) {
                    *a ^= b;
                }
                for (a, b) in acc[Z - s..].iter_mut().zip(tail) {
                    *a ^= b;
                }
            }
            acc.iter().all(|a| *a == 0)
        })
    }
}

pub struct Decoder {
    code: Code,
    l: Vec<i16>,
    r: Vec<[i16; Z]>,
    q: Vec<[i16; Z]>,
    hard: Vec<u8>,
}

/// Input LLRs are clamped to this magnitude.
pub const LLR_MAX: i16 = 255;

impl Decoder {
    pub fn new(rate: Rate) -> Decoder {
        let code = Code::new(rate);
        let edges = code.rows.iter().map(|r| r.len()).sum();
        let deg = code.rows.iter().map(|r| r.len()).max().unwrap();
        Decoder {
            code,
            l: vec![0; N],
            r: vec![[0; Z]; edges],
            q: vec![[0; Z]; deg],
            hard: vec![0; N],
        }
    }

    pub fn code(&self) -> &Code {
        &self.code
    }

    /// Decodes LLRs (positive means bit 0). Returns the hard-decided codeword
    /// and the iterations used when every parity check holds.
    pub fn decode(&mut self, llr: &[i16], max_iter: usize) -> Option<(&[u8], usize)> {
        self.l.copy_from_slice(llr);
        for r in self.r.iter_mut() {
            *r = [0; Z];
        }
        for it in 0..=max_iter {
            for (h, l) in self.hard.iter_mut().zip(&self.l) {
                *h = (*l < 0) as u8;
            }
            if self.code.check(&self.hard) {
                return Some((&self.hard, it));
            }
            if it < max_iter {
                self.iterate();
            }
        }
        None
    }

    fn iterate(&mut self) {
        let mut e0 = 0;
        for row in &self.code.rows {
            let d = row.len();
            let mut min1 = [i16::MAX; Z];
            let mut min2 = [i16::MAX; Z];
            let mut sign = [0i16; Z];
            for (j, &(c, s)) in row.iter().enumerate() {
                let (tail, head) = self.l[c * Z..(c + 1) * Z].split_at(s);
                let q = &mut self.q[j];
                q[..Z - s].copy_from_slice(head);
                q[Z - s..].copy_from_slice(tail);
                let r = &self.r[e0 + j];
                for z in 0..Z {
                    let v = q[z] - r[z];
                    q[z] = v;
                    let a = v.abs();
                    let m1 = min1[z];
                    min2[z] = min2[z].min(a.max(m1));
                    min1[z] = m1.min(a);
                    sign[z] ^= v;
                }
            }
            for (j, &(c, s)) in row.iter().enumerate() {
                let q = &mut self.q[j];
                let r = &mut self.r[e0 + j];
                for z in 0..Z {
                    let v = q[z];
                    let a = v.abs();
                    let m = if a == min1[z] { min2[z] } else { min1[z] };
                    // Normalisation factor 0.8125.
                    let m = (m - (m >> 3) - (m >> 4)).min(4000);
                    let neg = (sign[z] ^ v) >> 15;
                    let rn = (m ^ neg) - neg;
                    r[z] = rn;
                    q[z] = (v + rn).clamp(-16000, 16000);
                }
                let (tail, head) = self.l[c * Z..(c + 1) * Z].split_at_mut(s);
                head.copy_from_slice(&q[..Z - s]);
                tail.copy_from_slice(&q[Z - s..]);
            }
            e0 += d;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::Rng;

    #[test]
    fn encode_satisfies_checks() {
        for rate in [Rate::R23, Rate::R34, Rate::R56] {
            let c = Code::new(rate);
            let mut rng = Rng::new(7);
            for _ in 0..20 {
                let mut w = vec![0u8; N];
                for b in w[..c.k()].iter_mut() {
                    *b = (rng.next_u32() & 1) as u8;
                }
                c.encode(&mut w);
                assert!(c.check(&w), "{rate:?}");
            }
        }
    }

    /// Frame error rates on an AWGN channel. A wrong base matrix entry shows
    /// up here as a clear shift of the waterfall.
    #[test]
    fn waterfall() {
        for (rate, ebn0_ok) in [(Rate::R23, 2.3f32), (Rate::R34, 2.8), (Rate::R56, 3.5)] {
            let mut d = Decoder::new(rate);
            let k = d.code().k();
            let mut rng = Rng::new(3);
            let r = k as f32 / N as f32;
            let sigma = (1.0 / (2.0 * r * 10f32.powf(ebn0_ok / 10.0))).sqrt();
            let mut fails = 0;
            for _ in 0..200 {
                let mut w = vec![0u8; N];
                for b in w[..k].iter_mut() {
                    *b = (rng.next_u32() & 1) as u8;
                }
                d.code().encode(&mut w);
                let llr: Vec<i16> = w
                    .iter()
                    .map(|b| {
                        let y = 1.0 - 2.0 * *b as f32 + sigma * rng.gauss();
                        (y * 48.0).clamp(-255.0, 255.0) as i16
                    })
                    .collect();
                match d.decode(&llr, 20) {
                    Some((h, _)) if h == &w[..] => {}
                    _ => fails += 1,
                }
            }
            println!("{rate:?} at {ebn0_ok} dB: {fails}/200 frame errors");
            assert!(fails <= 10, "{rate:?} {fails}");
        }
    }
}
