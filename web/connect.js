// The secure connection. The receiving page makes a key pair and shows the public
// half as a code. The sender scans it and encrypts to it, so what follows can be
// filmed or recorded without being read. Only what the browser provides is used:
// ECDH on P-256, HKDF-SHA-256 and AES-256-GCM.

const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const MARK = [76, 68, 67, 49]; // LDC1
const enc = new TextEncoder();
const { subtle } = crypto;

export const KEY_SIZE = 32;
export const TAG_SIZE = 16;
export class WrongDevice extends Error {}

const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => { out.set(p, at); return at + p.length; }, 0);
  return out;
};

function power(base, exponent) {
  let out = 1n;
  for (let b = base % P, e = exponent; e; e >>= 1n) {
    if (e & 1n) out = out * b % P;
    b = b * b % P;
  }
  return out;
}

/** A public key travels as its x alone. Both points with that x give the same
    shared secret, so either will do. Throws if no point has it. */
async function fromX(x) {
  const n = BigInt(`0x${[...x].map((b) => b.toString(16).padStart(2, '0')).join('')}`);
  const square = (((n * n - 3n) * n + B) % P + P) % P;
  const y = power(square, (P + 1n) / 4n);
  if (n >= P || y * y % P !== square) throw new WrongDevice();
  const hex = y.toString(16).padStart(64, '0');
  const raw = join([4], x, Uint8Array.from({ length: 32 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16)));
  return subtle.importKey('raw', raw, CURVE, false, []);
}

/** A key pair whose secret half cannot be read out, even by this page. */
export async function newKey() {
  const pair = await subtle.generateKey(CURVE, false, ['deriveBits']);
  return { secret: pair.privateKey, x: new Uint8Array(await subtle.exportKey('raw', pair.publicKey)).slice(1, 33) };
}

async function agree(secret, other, from, to) {
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await fromX(other) }, secret, 256);
  const base = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey', 'deriveBits']);
  const use = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: join(from, to), info: enc.encode(info) });
  return {
    key: await subtle.deriveKey(use('lightdrop key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    /** Six digits both screens show. Slow to work out, so an impostor cannot try
        a million keys to find one that gives the same digits. */
    async check() {
      const seed = await subtle.importKey('raw', await subtle.deriveBits(use('lightdrop check'), base, 256), 'PBKDF2', false, ['deriveBits']);
      const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(16), iterations: 600_000 }, seed, 64);
      const n = String(new DataView(bits).getBigUint64(0) % 1_000_000n).padStart(6, '0');
      return `${n.slice(0, 3)} ${n.slice(3)}`;
    },
  };
}

// Every message has its own sender key, so its AES key is used once and the nonce
// can be fixed.
const cipher = (extra) => ({ name: 'AES-GCM', iv: new Uint8Array(12), additionalData: extra });

/** Encrypts to the device with public key `to`. Sends `from` along with `body`. */
export async function seal(bytes, to, extra) {
  const mine = await newKey();
  const { key, check } = await agree(mine.secret, to, mine.x, to);
  const [body, digits] = await Promise.all([subtle.encrypt(cipher(extra), key, bytes), check()]);
  return { from: mine.x, body: new Uint8Array(body), check: digits };
}

/** Opens what was sealed to `key`. Throws WrongDevice if it was not, or was altered. */
export async function unseal(body, key, from, extra) {
  const { key: aes, check } = await agree(key.secret, from, from, key.x);
  let bytes;
  try {
    bytes = new Uint8Array(await subtle.decrypt(cipher(extra), aes, body));
  } catch {
    throw new WrongDevice();
  }
  return { bytes, check: await check() };
}

/** What the code on the receiving screen holds. */
export const writeCode = (key) => join(MARK, key.x);

/** The public key in a scanned code, or null if it holds none. */
export async function readCode(bytes) {
  if (bytes.length !== MARK.length + KEY_SIZE || MARK.some((b, i) => bytes[i] !== b)) return null;
  const x = bytes.slice(MARK.length);
  return fromX(x).then(() => x, () => null);
}

// ---- This page's side ------------------------------------------------------------

let mine;
/** This device's key for receiving. It lasts until the page closes. */
export const myKey = () => (mine ??= newKey());

/** The device this page sends to, once its code is scanned. */
export const peer = { x: null };
