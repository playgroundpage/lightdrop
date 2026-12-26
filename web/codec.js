// Loads the WebAssembly codec. Each worker gets its own instance.
export async function loadCodec() {
  const res = await fetch(new URL('./codec.wasm', import.meta.url));
  if (!res.ok) throw new Error('Could not load codec.wasm');
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer());
  const x = instance.exports;
  return {
    x,
    // Always make a fresh view: memory moves when it grows.
    bytes: (p, n) => new Uint8Array(x.memory.buffer, p, n),
    floats: (p, n) => new Float32Array(x.memory.buffer, p, n),
  };
}
