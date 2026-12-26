//! Packets, transfer metadata, and the RaptorQ sessions at both ends.
//!
//! One LDPC codeword carries one packet:
//! `session:u16 | block:u8 esi:u24 | symbol[SYMBOL] | crc32`.
//! Block 255 marks a metadata packet, which describes the transfer.

use crate::ldpc::Rate;
use crate::util::crc32;
use raptorq::{
    EncodingPacket, ObjectTransmissionInformation, PayloadId, SourceBlockDecoder,
    SourceBlockEncoder,
};
use std::collections::HashSet;

pub const RATE: Rate = Rate::R34;
/// Whole bytes in one codeword's information bits.
pub const PACKET: usize = 182;
pub const SYMBOL: usize = PACKET - 10;
/// Source symbols per block. Large enough that uneven loss between blocks costs
/// almost nothing, small enough that solving a block does not stall the receiver.
pub const BLOCK_SYMBOLS: usize = 8192;
pub const MAX_BLOCKS: usize = 255;
pub const MAX_TRANSFER: usize = MAX_BLOCKS * BLOCK_SYMBOLS * SYMBOL;
const META_BLOCK: u8 = 255;
const VERSION: u8 = 1;
/// Metadata fields supplied by the application, after version and length.
pub const META_BODY: usize = SYMBOL - 6;

fn seal(session: u16, id: [u8; 4], body: &[u8]) -> [u8; PACKET] {
    let mut p = [0u8; PACKET];
    p[..2].copy_from_slice(&session.to_be_bytes());
    p[2..6].copy_from_slice(&id);
    p[6..6 + body.len()].copy_from_slice(body);
    let c = crc32(&p[..PACKET - 4]) ^ 0x4C44_5631;
    p[PACKET - 4..].copy_from_slice(&c.to_be_bytes());
    p
}

pub fn is_valid(p: &[u8]) -> bool {
    let c = crc32(&p[..PACKET - 4]) ^ 0x4C44_5631;
    p.len() == PACKET && p[PACKET - 4..] == c.to_be_bytes()
}

/// Splits a transfer into blocks: (symbols, bytes) for each.
fn blocks(len: usize) -> Vec<(usize, usize)> {
    let total = len.div_ceil(SYMBOL);
    let n = total.div_ceil(BLOCK_SYMBOLS).max(1);
    let (big, extra) = (total / n, total % n);
    let mut left = len;
    (0..n)
        .map(|i| {
            let k = big + (i < extra) as usize;
            let b = left.min(k * SYMBOL);
            left -= b;
            (k, b)
        })
        .collect()
}

fn config(k: usize) -> ObjectTransmissionInformation {
    ObjectTransmissionInformation::new((k * SYMBOL) as u64, SYMBOL as u16, 1, 1, 4)
}

struct TxBlock {
    start: usize,
    k: usize,
    enc: Option<SourceBlockEncoder>,
}

pub struct TxSession {
    session: u16,
    data: Vec<u8>,
    meta: [u8; PACKET],
    blocks: Vec<TxBlock>,
    source_total: usize,
    /// Packets handed out so far.
    pub sent: u64,
}

impl TxSession {
    pub fn new(session: u16, mut data: Vec<u8>, meta_body: &[u8]) -> TxSession {
        assert!(!data.is_empty() && data.len() <= MAX_TRANSFER && meta_body.len() <= META_BODY);
        let len = data.len();
        let plan = blocks(len);
        let source_total = plan.iter().map(|b| b.0).sum();
        data.resize(source_total * SYMBOL, 0);
        let mut start = 0;
        let blocks = plan
            .iter()
            .map(|&(k, _)| {
                let b = TxBlock { start, k, enc: None };
                start += k * SYMBOL;
                b
            })
            .collect();
        let mut body = vec![VERSION];
        body.extend_from_slice(&(len as u64).to_be_bytes()[3..]);
        body.extend_from_slice(meta_body);
        let meta = seal(session, [META_BLOCK, 0, 0, 0], &body);
        TxSession { session, data, meta, blocks, source_total, sent: 0 }
    }

    pub fn source_total(&self) -> usize {
        self.source_total
    }

    /// Computes the repair encoder of one more block. Returns false when every
    /// block is ready. Called while idle so the first repair frame is not late.
    pub fn prepare(&mut self) -> bool {
        match self.blocks.iter().position(|b| b.enc.is_none()) {
            Some(i) => {
                self.encoder(i);
                true
            }
            None => false,
        }
    }

    fn encoder(&mut self, i: usize) -> &SourceBlockEncoder {
        let b = &mut self.blocks[i];
        let data = &self.data[b.start..b.start + b.k * SYMBOL];
        b.enc.get_or_insert_with(|| SourceBlockEncoder::new(0, &config(b.k), data))
    }

    pub fn meta(&self) -> &[u8; PACKET] {
        &self.meta
    }

    /// Source symbols once, then fresh repair symbols for ever. No
    /// packet is sent twice, so every one a receiver catches is new to it.
    pub fn next(&mut self) -> [u8; PACKET] {
        let n = self.sent as usize;
        self.sent += 1;
        if n < self.source_total {
            // Interleaved, so a gap (or a late start) costs every block equally.
            let (i, esi) = (n % self.blocks.len(), n / self.blocks.len());
            let at = self.blocks[i].start + esi * SYMBOL;
            return seal(self.session, id(i, esi), &self.data[at..at + SYMBOL]);
        }
        let r = n - self.source_total;
        let nb = self.blocks.len();
        let i = r % nb;
        let k = self.blocks[i].k;
        // Repair numbers wrap long before the 24-bit symbol id runs out.
        let rep = r / nb % ((1 << 24) - BLOCK_SYMBOLS * 2);
        let session = self.session;
        let p = self.encoder(i).repair_packets(rep as u32, 1);
        seal(session, id(i, k + rep), p[0].data())
    }
}

fn id(block: usize, esi: usize) -> [u8; 4] {
    ((block as u32) << 24 | esi as u32).to_be_bytes()
}

struct RxBlock {
    k: usize,
    source: Vec<u8>,
    have: Vec<bool>,
    have_n: usize,
    repair: Vec<(u32, Vec<u8>)>,
    repair_ids: HashSet<u32>,
    done: bool,
    /// Do not attempt another solve below this many symbols.
    next_try: usize,
}

impl RxBlock {
    fn count(&self) -> usize {
        (self.have_n + self.repair.len()).min(self.k)
    }

    fn add(&mut self, esi: usize, sym: &[u8]) -> bool {
        if self.done {
            return false;
        }
        if esi < self.k {
            if self.have[esi] {
                return false;
            }
            self.have[esi] = true;
            self.have_n += 1;
            if self.source.is_empty() {
                self.source = vec![0; self.k * SYMBOL];
            }
            self.source[esi * SYMBOL..(esi + 1) * SYMBOL].copy_from_slice(sym);
        } else {
            if !self.repair_ids.insert(esi as u32) {
                return false;
            }
            self.repair.push((esi as u32, sym.to_vec()));
        }
        true
    }

    fn try_finish(&mut self) {
        if self.done {
            return;
        }
        if self.have_n < self.k {
            let total = self.have_n + self.repair.len();
            if total < self.k.max(self.next_try) {
                return;
            }
            let mut dec = SourceBlockDecoder::new(0, &config(self.k), (self.k * SYMBOL) as u64);
            let src = (0..self.k).filter(|i| self.have[*i]).map(|i| {
                EncodingPacket::new(
                    PayloadId::new(0, i as u32),
                    self.source[i * SYMBOL..(i + 1) * SYMBOL].to_vec(),
                )
            });
            let rep = self
                .repair
                .iter()
                .map(|(e, d)| EncodingPacket::new(PayloadId::new(0, *e), d.clone()));
            match dec.decode(src.chain(rep)) {
                Some(d) => self.source = d,
                None => {
                    self.next_try = total + 1;
                    return;
                }
            }
        }
        self.done = true;
        self.repair = vec![];
        self.repair_ids = HashSet::new();
    }
}

#[derive(Default)]
pub struct RxSession {
    session: Option<u16>,
    rival: (u16, u32),
    pub len: usize,
    pub meta: Vec<u8>,
    blocks: Vec<RxBlock>,
    /// Packets that arrived before the metadata did.
    early: Vec<Vec<u8>>,
    early_ids: HashSet<u32>,
    pub symbols_needed: usize,
    /// Distinct packets received, including any beyond the minimum.
    pub unique: u64,
}

impl RxSession {
    pub fn is_done(&self) -> bool {
        !self.blocks.is_empty() && self.blocks.iter().all(|b| b.done)
    }

    pub fn session(&self) -> Option<u16> {
        self.session
    }

    pub fn symbols_have(&self) -> usize {
        if self.blocks.is_empty() {
            self.early.len()
        } else {
            self.blocks.iter().map(|b| if b.done { b.k } else { b.count() }).sum()
        }
    }

    /// Fills `out` with how complete each slice of the transfer is, 0 to 255.
    pub fn map(&self, out: &mut [u8]) {
        let total: usize = self.blocks.iter().map(|b| b.k).sum();
        out.fill(0);
        if total == 0 {
            return;
        }
        let n = out.len();
        let mut hit = vec![(0u32, 0u32); n];
        let mut base = 0;
        for b in &self.blocks {
            for i in 0..b.k {
                let h = &mut hit[(base + i) * n / total];
                h.1 += 1;
                h.0 += (b.done || b.have[i]) as u32;
            }
            base += b.k;
        }
        for (i, (o, h)) in out.iter_mut().zip(&hit).enumerate() {
            // Fewer symbols than slices: borrow the symbol under this slice.
            *o = if h.1 > 0 {
                (h.0 * 255 / h.1) as u8
            } else {
                let mut s = i * total / n;
                let mut v = 0;
                for b in &self.blocks {
                    if s < b.k {
                        v = (b.done || b.have[s]) as u8 * 255;
                        break;
                    }
                    s -= b.k;
                }
                v
            };
        }
    }

    /// Accepts a CRC-checked packet. Returns true when it was new.
    pub fn push(&mut self, p: &[u8]) -> bool {
        let sid = u16::from_be_bytes([p[0], p[1]]);
        match self.session {
            Some(s) if s == sid => self.rival = (0, 0),
            None => self.session = Some(sid),
            Some(_) => {
                // Another transfer is on screen. Follow it once that is certain.
                if self.rival.0 != sid {
                    self.rival = (sid, 0);
                }
                self.rival.1 += 1;
                if self.rival.1 < 12 || self.is_done() {
                    return false;
                }
                *self = RxSession { session: Some(sid), ..Default::default() };
            }
        }
        let body = &p[6..6 + SYMBOL];
        let block = p[2];
        let esi = u32::from_be_bytes([0, p[3], p[4], p[5]]) as usize;
        if block == META_BLOCK {
            return self.start(body);
        }
        if self.blocks.is_empty() {
            let id = u32::from_be_bytes([p[2], p[3], p[4], p[5]]);
            if self.early.len() < 65536 && self.early_ids.insert(id) {
                self.early.push(p.to_vec());
                self.unique += 1;
                return true;
            }
            return false;
        }
        let Some(b) = self.blocks.get_mut(block as usize) else { return false };
        let new = b.add(esi, body);
        if new {
            self.unique += 1;
            b.try_finish();
        }
        new
    }

    fn start(&mut self, body: &[u8]) -> bool {
        if !self.blocks.is_empty() || body[0] != VERSION {
            return false;
        }
        let mut l = [0u8; 8];
        l[3..].copy_from_slice(&body[1..6]);
        let len = u64::from_be_bytes(l) as usize;
        if len == 0 || len > MAX_TRANSFER {
            return false;
        }
        self.len = len;
        self.meta = body[6..].to_vec();
        self.blocks = blocks(len)
            .iter()
            .map(|&(k, _)| RxBlock {
                k,
                source: vec![],
                have: vec![false; k],
                have_n: 0,
                repair: vec![],
                repair_ids: HashSet::new(),
                done: false,
                next_try: 0,
            })
            .collect();
        self.symbols_needed = self.blocks.iter().map(|b| b.k).sum();
        self.unique = 0;
        self.early_ids = HashSet::new();
        for p in std::mem::take(&mut self.early) {
            self.push(&p);
        }
        true
    }

    /// Assembles the transfer. The caller still verifies its SHA-256.
    pub fn take(&mut self) -> Option<Vec<u8>> {
        if !self.is_done() {
            return None;
        }
        let mut out = Vec::with_capacity(self.symbols_needed * SYMBOL);
        for b in self.blocks.iter_mut() {
            out.extend_from_slice(&b.source);
            b.source = vec![];
        }
        out.truncate(self.len);
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::Rng;

    fn random(n: usize, seed: u64) -> Vec<u8> {
        let mut r = Rng::new(seed);
        (0..n).map(|_| r.next_u32() as u8).collect()
    }

    /// Drops packets at random, joins late, and still rebuilds the data.
    #[test]
    fn survives_loss_and_late_start() {
        for (len, loss, skip) in [
            (1, 0.0, 0),
            (171, 0.5, 3),
            (5_000, 0.3, 10),
            (300_000, 0.4, 500),
            (3_500_000, 0.25, 4000),
        ] {
            let data = random(len, len as u64);
            let mut tx = TxSession::new(9, data.clone(), b"hello");
            let mut rx = RxSession::default();
            let mut r = Rng::new(1);
            for _ in 0..skip {
                tx.next();
            }
            let mut got = 0;
            while !rx.is_done() {
                let p = tx.next();
                assert!(is_valid(&p));
                if r.unit() >= loss {
                    rx.push(&p);
                    got += 1;
                }
                if got == 40 || len < 5000 {
                    rx.push(tx.meta());
                }
                assert!(got < rx.symbols_needed.max(100) * 2);
            }
            println!("{len} bytes: {got} packets for {}", rx.symbols_needed);
            assert_eq!(&rx.meta[..5], b"hello");
            assert_eq!(rx.take().unwrap(), data);
        }
    }

    #[test]
    fn follows_a_new_transfer() {
        let a = random(50_000, 1);
        let b = random(60_000, 2);
        let mut ta = TxSession::new(1, a, b"");
        let mut tb = TxSession::new(2, b.clone(), b"");
        let mut rx = RxSession::default();
        rx.push(ta.meta());
        for _ in 0..50 {
            rx.push(&ta.next());
        }
        while !rx.is_done() {
            rx.push(tb.meta());
            rx.push(&tb.next());
        }
        assert_eq!(rx.take().unwrap(), b);
    }
}
