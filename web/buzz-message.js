// What a vibration carries: one byte for the kind, then text or a tiny file.
import { safeName } from './container.js';

const FILE = 1;
const PACKED = 2;
const LIMIT = 1_000_000; // most a message may unpack to

const through = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function bytesOf(what) {
  if (typeof what === 'string') return new TextEncoder().encode(what);
  const name = new TextEncoder().encode(what.name).subarray(0, 255);
  const out = new Uint8Array(1 + name.length + what.size);
  out[0] = name.length;
  out.set(name, 1);
  out.set(new Uint8Array(await what.arrayBuffer()), 1 + name.length);
  return out;
}

/** `what` is a string or a File. */
export async function wrap(what) {
  let body = await bytesOf(what);
  let kind = typeof what === 'string' ? 0 : FILE;
  const small = await through(body, new CompressionStream('deflate-raw'));
  if (small.length < body.length) {
    body = small;
    kind |= PACKED;
  }
  const out = new Uint8Array(1 + body.length);
  out[0] = kind;
  out.set(body, 1);
  return out;
}

export async function unwrap(bytes) {
  let body = bytes.subarray(1);
  if (bytes[0] & PACKED) {
    const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > LIMIT) { await reader.cancel(); throw new Error('The message unpacks to more than 1 MB.'); }
      parts.push(value);
    }
    body = new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  if (!(bytes[0] & FILE)) return new TextDecoder().decode(body);
  const name = new TextDecoder().decode(body.subarray(1, 1 + body[0]));
  return new File([body.subarray(1 + body[0])], safeName(name));
}
