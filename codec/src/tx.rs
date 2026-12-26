//! Turns packets into displayable frames.

use crate::layout::{colour, Layout, Mode, DATA};
use crate::ldpc::{Code, N};
use crate::packet::{TxSession, PACKET, RATE};

pub struct Transmitter {
    pub session: TxSession,
    pub layout: Layout,
    code: Code,
    frame: u64,
    /// Colour of every cell in the latest frame.
    pub cells: Vec<u8>,
}

/// Codeword bits for one packet, before scrambling.
pub fn codeword(code: &Code, packet: &[u8; PACKET]) -> Vec<u8> {
    let mut w = vec![0u8; N];
    for (i, b) in packet.iter().enumerate() {
        for k in 0..8 {
            w[i * 8 + k] = b >> (7 - k) & 1;
        }
    }
    code.encode(&mut w);
    w
}

impl Transmitter {
    pub fn new(session: TxSession, mode: Mode) -> Transmitter {
        let layout = Layout::new(mode);
        let cells = vec![0; layout.w * layout.h];
        Transmitter { session, layout, code: Code::new(RATE), frame: 0, cells }
    }

    pub fn set_mode(&mut self, mode: Mode) {
        if mode != self.layout.mode {
            self.layout = Layout::new(mode);
            self.cells = vec![0; self.layout.w * self.layout.h];
        }
    }

    pub fn next_frame(&mut self) -> &[u8] {
        let mode = self.layout.mode;
        let tiles = mode.tiles();
        // One tile per frame, in a different place each time, describes the
        // transfer. It always uses the sturdiest plane.
        let meta_tile = (self.frame as usize).wrapping_mul(7) % tiles;
        let every = if tiles * mode.planes < 12 { 3 } else { 1 };
        let send_meta = self.frame % every == 0;
        self.frame += 1;
        let mut words: Vec<Vec<u8>> = Vec::with_capacity(tiles * mode.planes);
        for t in 0..tiles {
            for p in 0..mode.planes {
                let packet = if send_meta && t == meta_tile && p == 0 {
                    *self.session.meta()
                } else {
                    self.session.next()
                };
                let mut w = codeword(&self.code, &packet);
                for (b, s) in w.iter_mut().zip(&self.layout.scramble[t * mode.planes + p]) {
                    *b ^= s;
                }
                words.push(w);
            }
        }
        self.cells.copy_from_slice(&self.layout.fixed);
        for t in 0..tiles {
            let w = &words[t * mode.planes..(t + 1) * mode.planes];
            let cells = &mut self.cells;
            self.layout.for_data(t, |bit, c| {
                let mut b = [0u8; 3];
                for (p, w) in w.iter().enumerate() {
                    b[p] = w[bit];
                }
                cells[c] = colour(mode.planes, b);
            });
        }
        debug_assert!(self.cells.iter().all(|c| *c != DATA));
        &self.cells
    }
}
