// Reads one camera frame at a time and returns the packets it found.
import { loadCodec } from './codec.js';

// Failures inside promises must reach the page, which listens for `error`.
self.addEventListener('unhandledrejection', (e) => setTimeout(() => { throw e.reason; }));

const ready = loadCodec();
let rx = 0;
let buf = 0;
let room = 0;
let canvas;

function space(x, n) {
  if (n > room) {
    if (buf) x.dealloc(buf, room);
    room = n;
    buf = x.alloc(n);
  }
  return buf;
}

async function fromVideoFrame({ x, bytes }, f) {
  const rgb = /^(RGB|BGR)[AX]$/.test(f.format ?? '');
  if (!rgb && f.format !== 'NV12' && f.format !== 'I420') return -1;
  const { width: w, height: h } = f.visibleRect;
  const n = f.allocationSize();
  const tmp = new Uint8Array(n);
  const planes = await f.copyTo(tmp);
  const p = space(x, n);
  bytes(p, n).set(tmp);
  if (rgb) return x.rx_rgba(rx, p, w, h, planes[0].stride, f.format[0] === 'B' ? 1 : 0);
  const [a, b, c] = planes;
  return f.format === 'NV12'
    ? x.rx_yuv(rx, p, n, w & ~1, h & ~1, a.stride, b.offset, b.offset + 1, b.stride, 2)
    : x.rx_yuv(rx, p, n, w & ~1, h & ~1, a.stride, b.offset, c.offset, b.stride, 1);
}

function fromPixels({ x, bytes }, { data, width: w, height: h }) {
  const p = space(x, data.length);
  bytes(p, data.length).set(data);
  return x.rx_rgba(rx, p, w, h, w * 4, 0);
}

function fromBitmap(codec, bmp) {
  const { width: w, height: h } = bmp;
  if (!canvas || canvas.width !== w || canvas.height !== h) canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return fromPixels(codec, ctx.getImageData(0, 0, w, h));
}

self.onmessage = async ({ data: { frame, by } }) => {
  const codec = await ready;
  const { x, bytes, floats } = codec;
  if (!rx) rx = x.rx_new();
  let n = -1;
  let size = [0, 0];
  try {
    if (self.VideoFrame && frame instanceof VideoFrame) {
      size = [frame.visibleRect?.width ?? 0, frame.visibleRect?.height ?? 0];
      n = await fromVideoFrame(codec, frame);
    } else {
      size = [frame.width, frame.height];
      n = frame.data ? fromPixels(codec, frame) : fromBitmap(codec, frame);
    }
  } catch (e) {
    console.warn(e);
  } finally {
    frame.close?.();
  }
  if (n < 0) return postMessage({ unsupported: true, by });
  const packets = bytes(x.rx_packets(rx), n * x.packet_size()).slice();
  const info = floats(x.rx_info(rx), 24).slice();
  postMessage({ packets, info, size }, [packets.buffer, info.buffer]);
};
