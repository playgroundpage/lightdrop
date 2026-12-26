// Turns files into one transfer and back: header, optional gzip, optional
// AES-256-GCM, SHA-256. Uses only what the browser provides.

export const META_SIZE = 166;
const GZIP = 1;
const LOCKED = 2;
const KDF_ROUNDS = 600_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const readAll = (stream) => new Response(stream).arrayBuffer();

export async function deriveKey(phrase, salt, use) {
  const raw = enc.encode(phrase.normalize('NFKC').trim());
  const base = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: KDF_ROUNDS },
    base, { name: 'AES-GCM', length: 256 }, false, [use]);
}

/** Compresses a sample to see whether compressing everything is worth the time. */
async function shrinks(blob) {
  const step = Math.max(1, Math.floor(blob.size / 8));
  const parts = [];
  for (let at = 0; at < blob.size; at += step) parts.push(blob.slice(at, at + Math.min(step, 65536)));
  const sample = new Blob(parts);
  const out = await readAll(sample.stream().pipeThrough(new CompressionStream('gzip')));
  return out.byteLength < sample.size * 0.95;
}

/** A name that fits in `max` bytes without splitting a character. */
function clip(name, max) {
  let out = '';
  let n = 0;
  for (const ch of name) {
    n += enc.encode(ch).length;
    if (n > max - 3) return out + '…';
    out += ch;
  }
  return out;
}

export async function pack(files, phrase) {
  const list = files.map((f) => ({ n: f.name, s: f.size, t: f.type, m: f.lastModified }));
  const head = enc.encode(JSON.stringify(list));
  const lead = new DataView(new ArrayBuffer(4));
  lead.setUint32(0, head.length);
  const plain = new Blob([lead.buffer, head, ...files]);

  const meta = new Uint8Array(META_SIZE);
  const view = new DataView(meta.buffer);
  let flags = 0;
  let body;
  if (await shrinks(plain)) {
    flags |= GZIP;
    body = await readAll(plain.stream().pipeThrough(new CompressionStream('gzip')));
  } else {
    body = await plain.arrayBuffer();
  }
  if (phrase) flags |= LOCKED;
  meta[0] = flags;
  // Bytes 1-32 hold the digest, written last.
  crypto.getRandomValues(meta.subarray(33, 61)); // salt 16, nonce 12
  view.setUint8(61, Math.floor(plain.size / 2 ** 32));
  view.setUint32(62, plain.size >>> 0);
  if (phrase) {
    const key = await deriveKey(phrase, meta.slice(33, 49), 'encrypt');
    body = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: meta.slice(49, 61), additionalData: bound(meta) }, key, body);
  } else {
    // Names are shown while receiving, so they stay out of a locked transfer.
    view.setUint16(66, Math.min(files.length, 65535));
    const label = enc.encode(clip(files[0].name, META_SIZE - 69));
    meta[68] = label.length;
    meta.set(label, 69);
  }
  const data = new Uint8Array(body);
  meta.set(await sha256(data), 1);
  return { data, meta };
}

/** The clear-text fields that encryption authenticates: flags, salt, nonce, size. */
const bound = (meta) => {
  const a = new Uint8Array(34);
  a[0] = meta[0];
  a.set(meta.subarray(33, 66), 1);
  return a;
};

export function readMeta(meta) {
  const view = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  return {
    raw: meta.slice(),
    locked: (meta[0] & LOCKED) !== 0,
    gzip: (meta[0] & GZIP) !== 0,
    size: view.getUint8(61) * 2 ** 32 + view.getUint32(62),
    count: view.getUint16(66),
    label: dec.decode(meta.subarray(69, 69 + meta[68])),
  };
}

export async function matchesDigest(data, meta) {
  const got = await sha256(data);
  return got.every((b, i) => b === meta.raw[1 + i]);
}

export const digestHex = (meta) =>
  [...meta.raw.subarray(1, 33)].map((b) => b.toString(16).padStart(2, '0')).join('');

export class WrongPhrase extends Error {}

/** Reads a stream but stops if it grows past the size the sender declared. */
async function readBounded(stream, size) {
  const out = new Uint8Array(size);
  const reader = stream.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) {
      await reader.cancel();
      throw new Error('The transfer is larger than it said it would be.');
    }
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error('The transfer is shorter than it said it would be.');
  return out;
}

export async function unpack(data, meta, phrase) {
  let body = data;
  if (meta.locked) {
    const key = await deriveKey(phrase, meta.raw.slice(33, 49), 'decrypt');
    try {
      body = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: meta.raw.slice(49, 61), additionalData: bound(meta.raw) }, key, data));
    } catch {
      throw new WrongPhrase();
    }
  }
  if (meta.gzip) {
    const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
    body = await readBounded(stream, meta.size);
  }
  const n = new DataView(body.buffer, body.byteOffset, 4).getUint32(0);
  const list = JSON.parse(dec.decode(body.subarray(4, 4 + n)));
  let at = 4 + n;
  const used = new Set();
  return list.map((f) => {
    const size = Number(f.s);
    if (!Number.isSafeInteger(size) || size < 0 || at + size > body.length) {
      throw new Error('The file list does not match the data.');
    }
    const part = body.subarray(at, at + size);
    at += size;
    return new File([part], unique(safeName(f.n), used), {
      type: typeof f.t === 'string' ? f.t : '',
      lastModified: Number.isFinite(f.m) ? f.m : Date.now(),
    });
  });
}

/** Names come from another device: no paths, control or direction characters. */
export function safeName(name) {
  const s = String(name)
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/^\.{2,}|^\.$/, '_')
    .slice(0, 200)
    .trim();
  return s || 'file';
}

function unique(name, used) {
  const dot = name.lastIndexOf('.');
  const [a, b] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let out = name;
  for (let i = 2; used.has(out.toLowerCase()); i++) out = `${a} (${i})${b}`;
  used.add(out.toLowerCase());
  return out;
}

// Twelve characters from a 32-letter alphabet: 60 random bits, stretched by the
// key derivation. The letters i, l, o and u are left out so it reads well aloud.
export function makePhrase() {
  const set = '0123456789abcdefghjkmnpqrstvwxyz';
  const r = crypto.getRandomValues(new Uint8Array(12));
  return [...r].map((b, i) => (i && i % 4 === 0 ? '-' : '') + set[b & 31]).join('');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i;
});

/** A plain, uncompressed zip, so many files need only one save. */
export async function zip(files) {
  const parts = [];
  const dir = [];
  let at = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.arrayBuffer());
    let c = ~0;
    for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 255] ^ (c >>> 8);
    c = ~c >>> 0;
    const name = enc.encode(f.name);
    const d = new Date(f.lastModified);
    const year = Math.max(1980, d.getFullYear());
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const common = (v, o) => {
      v.setUint16(o, 20, true);
      v.setUint16(o + 2, 0x800, true); // names are UTF-8
      v.setUint16(o + 6, time, true);
      v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, c, true);
      v.setUint32(o + 14, data.length, true);
      v.setUint32(o + 18, data.length, true);
      v.setUint16(o + 22, name.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    common(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    common(entry, 6);
    entry.setUint32(42, at, true);
    parts.push(local.buffer, name, data);
    dir.push(entry.buffer, name);
    at += 30 + name.length + data.length;
  }
  const dirSize = dir.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}
