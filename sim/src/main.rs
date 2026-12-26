//! `lightdrop-sim sweep` measures decode rates over simulated cameras.

mod camera;
use camera::*;
use lightdrop_codec::layout::Mode;
use lightdrop_codec::packet::{TxSession, SYMBOL};
use lightdrop_codec::rx::{Image, Receiver};
use lightdrop_codec::tx::Transmitter;
use lightdrop_codec::util::Rng;
use std::time::Instant;

pub fn image(f: &Yuv) -> Image<'_> {
    Image { w: f.w, h: f.h, y: &f.y, ystride: f.w, u: &f.u, v: &f.v, cstride: f.w / 2, cstep: 1 }
}

fn random(n: usize) -> Vec<u8> {
    let mut r = Rng::new(5);
    (0..n).map(|_| r.next_u32() as u8).collect()
}

/// Clean frames only: how much of each frame decodes once the receiver settles.
fn sweep(name: &str, cam: &Camera, mode: Mode, frames: usize) -> String {
    let mut tx = Transmitter::new(TxSession::new(3, random(4_000_000), b""), mode);
    let mut rx = Receiver::new();
    let mut rng = Rng::new(11);
    let (mut good, mut tried, mut found, mut us, mut first, mut iters) = ([0; 3], [0; 3], 0, 0, 0, 0);
    let mut cell = 0.0;
    for n in 0..frames {
        let (w, h) = (mode.width(), mode.height());
        let cells = tx.next_frame().to_vec();
        let pose = cam.pose(w, h, &mut rng);
        let f = cam.shoot(&[Shown { cells: &cells, w, h }], &vec![(0, 0, 0.0); cam.h], &pose, &mut rng);
        let t = Instant::now();
        rx.process(&image(&f), |_| {});
        let r = &rx.report;
        if n == 0 {
            first = r.good.iter().sum::<u32>();
        }
        if n >= 3 {
            us += t.elapsed().as_micros();
            found += r.found as usize;
            iters += r.iterations;
            for p in 0..3 {
                good[p] += r.good[p];
                tried[p] += mode.tiles() as u32 * (p < mode.planes) as u32;
            }
            cell = r.cell;
        }
    }
    let n = frames - 3;
    let total: u32 = good.iter().sum();
    let pct = |p: usize| if tried[p] > 0 { good[p] as f32 * 100.0 / tried[p] as f32 } else { 0.0 };
    format!(
        "{name:7} {}x{}x{} cell {:.2}px found {}/{} first {:3}  planes {:3.0}% {:3.0}% {:3.0}%  {:6.1} KB/frame  it {:.1}  {:.1} ms",
        mode.nx, mode.ny, mode.planes, cell, found, n, first, pct(0), pct(1), pct(2),
        total as f32 * SYMBOL as f32 / n as f32 / 1000.0,
        iters as f32 / total.max(1) as f32,
        us as f32 / n as f32 / 1000.0
    )
}

/// When things happen, in milliseconds.
#[derive(Clone, Copy)]
struct Timing {
    /// Each display frame stays up this long.
    hold: f32,
    /// Display refresh sweep, top to bottom.
    scan: f32,
    camera_fps: f32,
    exposure: f32,
    /// Sensor readout, first row to last.
    readout: f32,
}

/// Runs a live link for `secs` and reports new data per second.
fn link(name: &str, cam: &Camera, mode: Mode, t: Timing, secs: f32) -> String {
    let (w, h) = (mode.width(), mode.height());
    let mut tx = Transmitter::new(TxSession::new(3, random(4_000_000), b""), mode);
    let mut rx = Receiver::new();
    let mut session = lightdrop_codec::packet::RxSession::default();
    let mut rng = Rng::new(21);
    let mut frames: Vec<Vec<u8>> = vec![];
    let mut prev: Option<Yuv> = None;
    let start = 40.0 + rng.unit() * t.hold;
    let warm = 0.2;
    let (mut new, mut n, mut us, mut cell) = (0usize, 0, 0, 0.0);
    let step = 1000.0 / t.camera_fps;
    while (n as f32) * step < (secs + warm) * 1000.0 {
        let t0 = start + n as f32 * step + rng.unit() * 0.5;
        let mut rows = vec![(0, 0, 0.0); cam.h];
        for (r, o) in rows.iter_mut().enumerate() {
            let y = r as f32 / cam.h as f32;
            // When this row starts exposing, on the clock of its screen line.
            let s = t0 + y * t.readout - y * t.scan;
            let a = (s / t.hold).floor();
            let over = (s + t.exposure - (a + 1.0) * t.hold).max(0.0) / t.exposure;
            *o = (a as usize, a as usize + 1, over.min(1.0));
        }
        let lo = rows.iter().map(|r| r.0).min().unwrap();
        let hi = rows.iter().map(|r| r.1).max().unwrap();
        while frames.len() <= hi {
            frames.push(tx.next_frame().to_vec());
        }
        let shown: Vec<Shown> = frames[lo..=hi].iter().map(|c| Shown { cells: c, w, h }).collect();
        for r in rows.iter_mut() {
            r.0 -= lo;
            r.1 -= lo;
        }
        let pose = cam.pose(w, h, &mut rng);
        let mut f = cam.shoot(&shown, &rows, &pose, &mut rng);
        if let (Some(p), true) = (&prev, cam.ghost > 0.0) {
            f.blend(p, cam.ghost);
        }
        let clock = Instant::now();
        let count = n as f32 * step >= warm * 1000.0;
        rx.process(&image(&f), |p| {
            if session.push(p) && count {
                new += 1;
            }
        });
        us += clock.elapsed().as_micros();
        cell = rx.report.cell;
        n += 1;
        prev = Some(f);
    }
    let peak = mode.tiles() as f32 * mode.planes as f32 * SYMBOL as f32 / t.hold;
    let rate = new as f32 * SYMBOL as f32 / secs / 1000.0;
    format!(
        "{name:7} {}x{}x{} cell {cell:.2}px hold {:4.1} cam {:2.0}fps exp {:4.1} read {:4.1}  {rate:6.1} KB/s of {peak:6.1} shown ({:3.0}%)  {:.1} ms",
        mode.nx, mode.ny, mode.planes, t.hold, t.camera_fps, t.exposure, t.readout,
        rate / peak * 100.0,
        us as f32 / n as f32 / 1000.0
    )
}

/// Films patterns recorded from the real sender page. The recording is a list of
/// `time_ms: f64, width: u32, height: u32, colours: [u8]`, little endian.
fn film(cam: &Camera, fps: f32, exposure: f32, readout: f32, input: &str, output: &str) {
    use std::io::Write;
    let raw = std::fs::read(input).unwrap();
    let (mut at, mut rec) = (0, vec![]);
    while at < raw.len() {
        let t = f64::from_le_bytes(raw[at..at + 8].try_into().unwrap()) as f32;
        let n = |o: usize| u32::from_le_bytes(raw[at + o..at + o + 4].try_into().unwrap()) as usize;
        let (w, h) = (n(8), n(12));
        rec.push((t, w, h, &raw[at + 16..at + 16 + w * h]));
        at += 16 + w * h;
    }
    let (first, last) = (rec[0].0, rec.last().unwrap().0);
    let count = ((last - first - 80.0) * fps / 1000.0) as usize;
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let mut out = std::io::BufWriter::new(std::fs::File::create(output).unwrap());
    writeln!(out, "YUV4MPEG2 W{} H{} F{}:1 Ip A1:1 C420jpeg", cam.w, cam.h, fps as u32).unwrap();
    for group in (0..count).collect::<Vec<_>>().chunks(threads) {
        let shots: Vec<Yuv> = std::thread::scope(|s| {
            let jobs: Vec<_> = group
                .iter()
                .map(|&n| {
                    let rec = &rec;
                    s.spawn(move || {
                        let mut rng = Rng::new(900 + n as u64);
                        let t0 = first + 20.0 + n as f32 * 1000.0 / fps;
                        let rows: Vec<_> = (0..cam.h)
                            .map(|r| {
                                let y = r as f32 / cam.h as f32;
                                let s = t0 + y * readout - y * 15.0;
                                let a = rec.partition_point(|f| f.0 <= s).saturating_sub(1);
                                let b = (a + 1).min(rec.len() - 1);
                                (a, b, ((s + exposure - rec[b].0) / exposure).clamp(0.0, 1.0))
                            })
                            .collect();
                        let lo = rows.iter().map(|r| r.0).min().unwrap();
                        let hi = rows.iter().map(|r| r.1).max().unwrap();
                        let shown: Vec<_> = rec[lo..=hi].iter().map(|f| Shown { cells: f.3, w: f.1, h: f.2 }).collect();
                        let rows: Vec<_> = rows.iter().map(|r| (r.0 - lo, r.1 - lo, r.2)).collect();
                        let pose = cam.pose(rec[lo].1, rec[lo].2, &mut rng);
                        cam.shoot(&shown, &rows, &pose, &mut rng)
                    })
                })
                .collect();
            jobs.into_iter().map(|j| j.join().unwrap()).collect()
        });
        for f in shots {
            out.write_all(b"FRAME\n").unwrap();
            for p in [&f.y, &f.u, &f.v] {
                out.write_all(p).unwrap();
            }
        }
    }
    println!("{count} camera frames of {} patterns", rec.len());
}

/// Runs jobs on every core and prints results in order.
fn pool(jobs: Vec<Box<dyn Fn() -> String + Send + Sync>>) {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let out = std::sync::Mutex::new(vec![String::new(); jobs.len()]);
    std::thread::scope(|s| {
        for _ in 0..std::thread::available_parallelism().map_or(4, |n| n.get()) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(j) = jobs.get(i) else { break };
                let r = j();
                out.lock().unwrap()[i] = r;
            });
        }
    });
    for l in out.into_inner().unwrap() {
        println!("{l}");
    }
}

fn camera(name: &str) -> Camera {
    match name {
        "phone" => Camera::phone(),
        "poor" => Camera::poor(),
        "webcam" => Camera::webcam(),
        "hot" => Camera::hot(),
        "ghosting" => Camera::ghosting(),
        o => panic!("unknown camera {o}"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(|s| s.as_str()) {
        // link <camera> <grid> <planes> <camera fps> <exposure> <readout> <hold>...
        Some("link") => {
            let cam = camera(&args[2]);
            let (a, b) = args[3].split_once('x').unwrap();
            let mode = Mode { nx: a.parse().unwrap(), ny: b.parse().unwrap(), planes: args[4].parse().unwrap() };
            let v: Vec<f32> = args[5..].iter().map(|v| v.parse().unwrap()).collect();
            let mut jobs: Vec<Box<dyn Fn() -> String + Send + Sync>> = vec![];
            for &hold in &v[3..] {
                let (cam, name) = (cam.clone(), args[2].clone());
                let t = Timing { hold, scan: 15.0, camera_fps: v[0], exposure: v[1], readout: v[2] };
                jobs.push(Box::new(move || link(&name, &cam, mode, t, 0.8)));
            }
            pool(jobs);
        }
        // film <camera> <fps> <exposure> <readout> <frames.bin> <out.y4m>
        Some("film") => film(&camera(&args[2]), args[3].parse().unwrap(), args[4].parse().unwrap(), args[5].parse().unwrap(), &args[6], &args[7]),
        // dump <camera> <grid> <planes> <count> <file>: raw I420 frames
        Some("dump") => {
            let cam = camera(&args[2]);
            let (a, b) = args[3].split_once('x').unwrap();
            let mode = Mode { nx: a.parse().unwrap(), ny: b.parse().unwrap(), planes: args[4].parse().unwrap() };
            let mut tx = Transmitter::new(TxSession::new(3, random(4_000_000), b""), mode);
            let mut rng = Rng::new(4);
            let mut out = vec![];
            for _ in 0..args[5].parse::<usize>().unwrap() {
                let (w, h) = (mode.width(), mode.height());
                let cells = tx.next_frame().to_vec();
                let pose = cam.pose(w, h, &mut rng);
                let f = cam.shoot(&[Shown { cells: &cells, w, h }], &vec![(0, 0, 0.0); cam.h], &pose, &mut rng);
                out.extend_from_slice(&f.y);
                out.extend_from_slice(&f.u);
                out.extend_from_slice(&f.v);
            }
            std::fs::write(&args[6], out).unwrap();
        }
        // sweep <camera> <planes> <grid>...
        Some("sweep") => {
            let cam = camera(&args[2]);
            let name = args[2].clone();
            let mut jobs: Vec<Box<dyn Fn() -> String + Send + Sync>> = vec![];
            for g in &args[4..] {
                let (a, b) = g.split_once('x').unwrap();
                let (nx, ny) = (a.parse().unwrap(), b.parse().unwrap());
                for p in args[3].bytes() {
                    let (cam, name) = (cam.clone(), name.clone());
                    let planes = (p - b'0') as usize;
                    jobs.push(Box::new(move || sweep(&name, &cam, Mode { nx, ny, planes }, 8)));
                }
            }
            pool(jobs);
        }
        _ => eprintln!("usage: sweep <phone|poor|webcam> <planes, e.g. 23> <grid, e.g. 8x5>..."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Share of codewords decoded over a few frames, after a short warm-up.
    fn share(cam: Camera, nx: usize, ny: usize, planes: usize) -> f32 {
        let mode = Mode { nx, ny, planes };
        let mut tx = Transmitter::new(TxSession::new(3, random(400_000), b""), mode);
        let mut rx = Receiver::new();
        let mut rng = Rng::new(31);
        let mut good = 0;
        for n in 0..5 {
            let (w, h) = (mode.width(), mode.height());
            let cells = tx.next_frame().to_vec();
            let pose = cam.pose(w, h, &mut rng);
            let f = cam.shoot(&[Shown { cells: &cells, w, h }], &vec![(0, 0, 0.0); cam.h], &pose, &mut rng);
            rx.process(&image(&f), |_| {});
            if n >= 2 {
                good += rx.report.good.iter().sum::<u32>();
            }
        }
        good as f32 / (3 * mode.tiles() * planes) as f32
    }

    #[test]
    fn default_speed_on_a_phone() {
        assert!(share(Camera::phone(), 6, 4, 3) > 0.99);
        assert!(share(Camera::hot(), 6, 4, 3) > 0.95);
    }

    #[test]
    fn faster_speeds_on_a_phone() {
        assert!(share(Camera::phone(), 8, 5, 3) > 0.97);
        assert!(share(Camera::phone(), 10, 6, 3) > 0.95);
    }

    #[test]
    fn slower_speeds_on_poor_cameras() {
        assert!(share(Camera::poor(), 5, 3, 2) > 0.97);
        assert!(share(Camera::poor(), 3, 2, 2) > 0.97);
        assert!(share(Camera::webcam(), 5, 3, 2) > 0.97);
    }

    #[test]
    fn any_rotation() {
        for roll in [90.0, 178.0, 272.0] {
            assert!(share(Camera { roll, fill: 0.8, ..Camera::phone() }, 3, 3, 2) > 0.97, "{roll}");
        }
    }

    #[test]
    fn nothing_to_see() {
        let cam = Camera::phone();
        let mut rng = Rng::new(8);
        let noise: Vec<u8> = (0..200 * 200).map(|_| rng.next_u32() as u8 & 7).collect();
        let pose = cam.pose(200, 200, &mut rng);
        let f = cam.shoot(&[Shown { cells: &noise, w: 200, h: 200 }], &vec![(0, 0, 0.0); cam.h], &pose, &mut rng);
        let mut rx = Receiver::new();
        rx.process(&image(&f), |_| panic!("made up a packet"));
        assert!(!rx.report.found);
    }
}
