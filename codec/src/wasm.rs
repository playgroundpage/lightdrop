//! Plain C-style exports for JavaScript. Pointers returned by `*_new` belong to
//! the caller; each worker creates one object and keeps it for life.
#![allow(clippy::missing_safety_doc)]

use crate::layout::Mode;
use crate::packet::{RxSession, TxSession, PACKET};
use crate::rx::{Image, Receiver};
use crate::tx::Transmitter;

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(n);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut u8, n: usize) {
    drop(Vec::from_raw_parts(p, 0, n));
}

// ---- Sending ---------------------------------------------------------------

/// Takes ownership of `data`, which must come from `alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn tx_new(
    data: *mut u8,
    len: usize,
    session: u32,
    meta: *const u8,
    meta_len: usize,
    nx: usize,
    ny: usize,
    planes: usize,
) -> *mut Transmitter {
    let data = Vec::from_raw_parts(data, len, len);
    let meta = std::slice::from_raw_parts(meta, meta_len);
    let s = TxSession::new(session as u16, data, meta);
    Box::into_raw(Box::new(Transmitter::new(s, Mode { nx, ny, planes })))
}

#[no_mangle]
pub unsafe extern "C" fn tx_mode(t: *mut Transmitter, nx: usize, ny: usize, planes: usize) {
    (*t).set_mode(Mode { nx, ny, planes });
}

/// Writes the next frame as RGBA pixels, one per cell.
#[no_mangle]
pub unsafe extern "C" fn tx_frame(t: *mut Transmitter, out: *mut u32) {
    let cells = (*t).next_frame();
    let out = std::slice::from_raw_parts_mut(out, cells.len());
    for (o, c) in out.iter_mut().zip(cells) {
        let c = *c as u32;
        *o = 0xFF00_0000 | (c & 1) * 0xFF | (c >> 1 & 1) * 0xFF00 | (c >> 2 & 1) * 0xFF_0000;
    }
}

/// Writes `n` packets, the first of them metadata. Lets tests skip the drawing.
#[no_mangle]
pub unsafe extern "C" fn tx_packets(t: *mut Transmitter, out: *mut u8, n: usize) {
    let out = std::slice::from_raw_parts_mut(out, n * PACKET);
    for (i, o) in out.chunks_exact_mut(PACKET).enumerate() {
        let s = &mut (*t).session;
        o.copy_from_slice(&if i == 0 { *s.meta() } else { s.next() });
    }
}

/// Prepares repair data for one more block. Returns 1 while work remains.
#[no_mangle]
pub unsafe extern "C" fn tx_prepare(t: *mut Transmitter) -> u32 {
    (*t).session.prepare() as u32
}

#[no_mangle]
pub unsafe extern "C" fn tx_sent(t: *const Transmitter) -> f64 {
    (*t).session.sent as f64
}

#[no_mangle]
pub unsafe extern "C" fn tx_total(t: *const Transmitter) -> usize {
    (*t).session.source_total()
}

// ---- Reading camera frames ---------------------------------------------------

pub struct Reader {
    rx: Receiver,
    packets: Vec<u8>,
    info: [f32; 24],
    yuv: Vec<u8>,
}

#[no_mangle]
pub extern "C" fn rx_new() -> *mut Reader {
    Box::into_raw(Box::new(Reader {
        rx: Receiver::new(),
        packets: vec![],
        info: [0.0; 24],
        yuv: vec![],
    }))
}

impl Reader {
    fn run(&mut self, img: &Image) -> usize {
        self.packets.clear();
        let packets = &mut self.packets;
        self.rx.process(img, |p| packets.extend_from_slice(p));
        let r = &self.rx.report;
        let m = r.mode.unwrap_or(Mode { nx: 0, ny: 0, planes: 0 });
        self.info[0] = r.found as u32 as f32;
        self.info[1] = m.nx as f32;
        self.info[2] = m.ny as f32;
        self.info[3] = m.planes as f32;
        for (i, q) in r.quad.iter().enumerate() {
            self.info[4 + 2 * i] = q.0;
            self.info[5 + 2 * i] = q.1;
        }
        self.info[12] = r.cell;
        for p in 0..3 {
            self.info[13 + p] = r.good[p] as f32;
            self.info[16 + p] = r.tried[p] as f32;
        }
        self.packets.len() / PACKET
    }
}

/// Reads a YUV 4:2:0 frame. Returns the number of packets found.
#[no_mangle]
pub unsafe extern "C" fn rx_yuv(
    r: *mut Reader,
    buf: *const u8,
    len: usize,
    w: usize,
    h: usize,
    ystride: usize,
    u: usize,
    v: usize,
    cstride: usize,
    cstep: usize,
) -> usize {
    let b = std::slice::from_raw_parts(buf, len);
    let need = |at: usize| at + cstride * (h / 2 - 1) + cstep * (w / 2 - 1);
    if w < 64 || h < 64 || ystride * (h - 1) + w > len || need(u) >= len || need(v) >= len {
        return 0;
    }
    let img = Image { w, h, y: b, ystride, u: &b[u..], v: &b[v..], cstride, cstep };
    (*r).run(&img)
}

/// Reads a 4-byte-per-pixel frame. `swap` is 1 when blue comes first.
#[no_mangle]
pub unsafe extern "C" fn rx_rgba(
    r: *mut Reader,
    buf: *const u8,
    w: usize,
    h: usize,
    stride: usize,
    swap: usize,
) -> usize {
    let r = &mut *r;
    let (w, h) = (w & !1, h & !1);
    if w < 64 || h < 64 {
        return 0;
    }
    let b = std::slice::from_raw_parts(buf, stride * h);
    let (cw, ch) = (w / 2, h / 2);
    let mut yuv = std::mem::take(&mut r.yuv);
    yuv.resize(w * h + 2 * cw * ch, 0);
    let (yp, c) = yuv.split_at_mut(w * h);
    let (up, vp) = c.split_at_mut(cw * ch);
    let (ri, bi) = if swap == 1 { (2, 0) } else { (0, 2) };
    for (row, line) in yp.chunks_exact_mut(w).zip(b.chunks(stride)) {
        for (y, p) in row.iter_mut().zip(line.chunks_exact(4)) {
            *y = ((p[ri] as u32 * 77 + p[1] as u32 * 150 + p[bi] as u32 * 29) >> 8) as u8;
        }
    }
    for j in 0..ch {
        let (a, c) = (&b[2 * j * stride..], &b[(2 * j + 1) * stride..]);
        for i in 0..cw {
            let o = i * 8;
            let sum = |k: usize| (a[o + k] as i32 + a[o + 4 + k] as i32 + c[o + k] as i32 + c[o + 4 + k] as i32) >> 2;
            let (rr, g, bb) = (sum(ri), sum(1), sum(bi));
            up[j * cw + i] = (((-43 * rr - 85 * g + 128 * bb) >> 8) + 128) as u8;
            vp[j * cw + i] = (((128 * rr - 107 * g - 21 * bb) >> 8) + 128) as u8;
        }
    }
    let n = r.run(&Image { w, h, y: yp, ystride: w, u: up, v: vp, cstride: cw, cstep: 1 });
    r.yuv = yuv;
    n
}

#[no_mangle]
pub unsafe extern "C" fn rx_packets(r: *const Reader) -> *const u8 {
    (*r).packets.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn rx_info(r: *const Reader) -> *const f32 {
    (*r).info.as_ptr()
}

// ---- Rebuilding ----------------------------------------------------------------

pub struct Builder {
    s: RxSession,
    out: Vec<u8>,
}

#[no_mangle]
pub extern "C" fn rs_new() -> *mut Builder {
    Box::into_raw(Box::new(Builder { s: RxSession::default(), out: vec![] }))
}

/// Adds packets. Returns how many were new.
#[no_mangle]
pub unsafe extern "C" fn rs_push(b: *mut Builder, p: *const u8, n: usize) -> usize {
    std::slice::from_raw_parts(p, n * PACKET)
        .chunks_exact(PACKET)
        .filter(|p| (*b).s.push(p))
        .count()
}

/// Reads one number: 0 session, 1 bytes, 2 symbols needed, 3 symbols held,
/// 4 done, 5 distinct packets.
#[no_mangle]
pub unsafe extern "C" fn rs_get(b: *const Builder, what: u32) -> f64 {
    let s = &(*b).s;
    match what {
        0 => s.session().map_or(-1.0, |v| v as f64),
        1 => s.len as f64,
        2 => s.symbols_needed as f64,
        3 => s.symbols_have() as f64,
        4 => s.is_done() as u32 as f64,
        _ => s.unique as f64,
    }
}

#[no_mangle]
pub unsafe extern "C" fn rs_meta(b: *const Builder) -> *const u8 {
    (*b).s.meta.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn rs_map(b: *const Builder, out: *mut u8, n: usize) {
    (*b).s.map(std::slice::from_raw_parts_mut(out, n));
}

/// Assembles the finished transfer and returns its address, or null.
#[no_mangle]
pub unsafe extern "C" fn rs_take(b: *mut Builder) -> *const u8 {
    match (*b).s.take() {
        Some(v) => {
            (*b).out = v;
            (*b).out.as_ptr()
        }
        None => std::ptr::null(),
    }
}

#[no_mangle]
pub extern "C" fn packet_size() -> usize {
    PACKET
}
#[no_mangle]
pub extern "C" fn meta_size() -> usize {
    crate::packet::META_BODY
}
#[no_mangle]
pub extern "C" fn max_transfer() -> usize {
    crate::packet::MAX_TRANSFER
}
