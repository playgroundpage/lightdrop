//! Geometry of one displayed frame.
//!
//! The frame is a grid of `nx` by `ny` tiles, each `T` cells square, plus a
//! strip `M` cells wide along the right and bottom edges. A small marker sits on
//! every tile corner so the receiver can follow lens distortion and shake. The
//! four outer corners carry large finder patterns instead.
//!
//! Each tile holds one LDPC codeword per colour plane and decodes on its own, so
//! a frame torn by the camera shutter still delivers its clean tiles.

use crate::ldpc;
use crate::util::Rng;

/// Tile pitch in cells.
pub const T: usize = 45;
/// Marker size in cells.
pub const M: usize = 5;
/// Finder size in cells (seven modules of two cells).
pub const F: usize = 14;
/// Finder centre, measured from its outer corner.
pub const FC: f32 = F as f32 / 2.0;
/// Pilot cells inside each tile.
pub const PILOTS: usize = T * T - M * M - ldpc::N;

pub const MIN_TILES: usize = 1;
pub const MAX_TILES: usize = 14;
pub const MAX_PLANES: usize = 3;

/// Cell colours are three bits: red = 1, green = 2, blue = 4.
pub const BLACK: u8 = 0;
pub const WHITE: u8 = 7;
/// Marks a cell that carries data.
pub const DATA: u8 = 255;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mode {
    pub nx: usize,
    pub ny: usize,
    /// Bits per cell: 1 (black and white), 2 (four colours) or 3 (eight).
    pub planes: usize,
}

impl Mode {
    pub fn width(&self) -> usize {
        self.nx * T + M
    }
    pub fn height(&self) -> usize {
        self.ny * T + M
    }
    pub fn tiles(&self) -> usize {
        self.nx * self.ny
    }
    /// Finder centres in cell coordinates: top left, top right, bottom right,
    /// bottom left.
    pub fn finders(&self) -> [(f32, f32); 4] {
        let (w, h) = (self.width() as f32, self.height() as f32);
        [(FC, FC), (w - FC, FC), (w - FC, h - FC), (FC, h - FC)]
    }
    pub fn is_corner(&self, i: usize, j: usize) -> bool {
        (i == 0 || i == self.nx) && (j == 0 || j == self.ny)
    }
    /// Colour of the finder covering a cell, if any.
    fn finder_at(&self, x: usize, y: usize) -> Option<u8> {
        let fold = |v: usize, n: usize| if v <= F { v } else { n.wrapping_sub(1).wrapping_sub(v) };
        let (a, b) = (fold(x, self.width()), fold(y, self.height()));
        if a > F || b > F {
            return None;
        }
        if a == F || b == F {
            return Some(WHITE);
        }
        let ring = |v: usize| (v / 2).min(6 - v / 2);
        Some(if ring(a).min(ring(b)) == 1 { WHITE } else { BLACK })
    }
}

/// Bits of a cell for each plane, turned into a colour.
#[inline]
pub fn colour(planes: usize, bits: [u8; 3]) -> u8 {
    match planes {
        1 => bits[0] * WHITE,
        2 => bits[0] * 2 | bits[1] * 5,
        _ => bits[0] * 2 | bits[1] | bits[2] * 4,
    }
}

/// The inverse of [`colour`].
#[inline]
pub fn plane_bit(planes: usize, colour: u8, plane: usize) -> u8 {
    match (planes, plane) {
        (_, 0) => colour >> 1 & 1,
        (_, 1) => colour & 1,
        _ => colour >> 2 & 1,
    }
}

pub fn marker_colour(a: usize, b: usize) -> u8 {
    let r = a.min(4 - a).min(b.min(4 - b));
    if r == 1 {
        WHITE
    } else {
        BLACK
    }
}

/// Pilot colour from absolute position, computable without a full layout.
pub fn pilot_colour(planes: usize, x: usize, y: usize) -> u8 {
    let mut h = (x as u32).wrapping_mul(0x9E37_79B1) ^ (y as u32).wrapping_mul(0x85EB_CA77);
    h ^= (planes as u32).wrapping_mul(0xC2B2_AE3D);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2C1B_3C6D);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297A_2D39);
    h ^= h >> 15;
    colour(planes, [(h & 1) as u8, (h >> 1 & 1) as u8, (h >> 2 & 1) as u8])
}

/// Tile-local cell positions outside the marker, in interleaved order. The first
/// [`PILOTS`] entries are pilots, the rest carry codeword bits 0..N.
pub fn tile_order() -> Vec<(u8, u8)> {
    let mut v = Vec::with_capacity(T * T);
    for y in 0..T {
        for x in 0..T {
            if x >= M || y >= M {
                v.push((x as u8, y as u8));
            }
        }
    }
    Rng::new(0x4C44_01).shuffle(&mut v);
    v
}

pub struct Layout {
    pub mode: Mode,
    pub w: usize,
    pub h: usize,
    /// Colour of every fixed or pilot cell, or [`DATA`].
    pub fixed: Vec<u8>,
    pub order: Vec<(u8, u8)>,
    /// Every cell with a known pseudo-random colour.
    pub pilots: Vec<u32>,
    /// Scrambling bits: `scramble[tile * planes + plane][bit]`.
    pub scramble: Vec<Vec<u8>>,
}

impl Layout {
    pub fn new(mode: Mode) -> Layout {
        let (w, h) = (mode.width(), mode.height());
        let mut fixed = vec![DATA; w * h];
        let mut pilots = vec![];
        let order = tile_order();
        for j in 0..mode.ny {
            for i in 0..mode.nx {
                for &(x, y) in &order[..PILOTS] {
                    let (x, y) = (i * T + x as usize, j * T + y as usize);
                    fixed[y * w + x] = pilot_colour(mode.planes, x, y);
                    pilots.push((y * w + x) as u32);
                }
            }
        }
        for y in 0..h {
            for x in 0..w {
                if x >= mode.nx * T || y >= mode.ny * T {
                    fixed[y * w + x] = pilot_colour(mode.planes, x, y);
                    pilots.push((y * w + x) as u32);
                }
            }
        }
        for y in 0..h {
            for x in 0..w {
                if let Some(c) = mode.finder_at(x, y) {
                    fixed[y * w + x] = c;
                } else if x % T < M && y % T < M && !mode.is_corner(x / T, y / T) {
                    fixed[y * w + x] = marker_colour(x % T, y % T);
                }
            }
        }
        pilots.retain(|p| {
            let (x, y) = (*p as usize % w, *p as usize / w);
            mode.finder_at(x, y).is_none() && !(x % T < M && y % T < M)
        });
        let scramble = (0..mode.tiles() * mode.planes)
            .map(|i| {
                let mut r = Rng::new(0x5C00_0000 + i as u64);
                (0..ldpc::N).map(|_| (r.next_u32() >> 31) as u8).collect()
            })
            .collect();
        Layout { mode, w, h, fixed, order, pilots, scramble }
    }

    /// Visits the data cells of a tile as (codeword bit, cell index). Bits whose
    /// cells are covered by a finder are skipped: they are never sent.
    pub fn for_data(&self, tile: usize, mut f: impl FnMut(usize, usize)) {
        let (i, j) = (tile % self.mode.nx, tile / self.mode.nx);
        let base = j * T * self.w + i * T;
        for (bit, &(x, y)) in self.order[PILOTS..].iter().enumerate() {
            let c = base + y as usize * self.w + x as usize;
            if self.fixed[c] == DATA {
                f(bit, c);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corners_match_and_colours_round_trip() {
        let m = Mode { nx: 4, ny: 3, planes: 3 };
        let l = Layout::new(m);
        for y in 0..F {
            for x in 0..F {
                let c = l.fixed[y * l.w + x];
                assert_eq!(c, l.fixed[y * l.w + l.w - 1 - x]);
                assert_eq!(c, l.fixed[(l.h - 1 - y) * l.w + x]);
            }
        }
        let row: Vec<u8> = (0..F).map(|x| l.fixed[7 * l.w + x] & 1).collect();
        assert_eq!(row, [0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0]);
        for planes in 1..=3 {
            for v in 0..1u8 << planes {
                let bits = [v & 1, v >> 1 & 1, v >> 2 & 1];
                let c = colour(planes, bits);
                for p in 0..planes {
                    assert_eq!(plane_bit(planes, c, p), bits[p]);
                }
            }
        }
    }

    #[test]
    fn every_cell_has_one_job() {
        let l = Layout::new(Mode { nx: 3, ny: 2, planes: 2 });
        let mut seen = vec![false; l.w * l.h];
        for t in 0..6 {
            l.for_data(t, |_, c| {
                assert!(!seen[c]);
                seen[c] = true;
            });
        }
        for (s, f) in seen.iter().zip(&l.fixed) {
            assert_eq!(*s, *f == DATA);
        }
    }
}
