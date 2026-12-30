async function measure(bytes) {
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) throw new Error("Unexpected imports");
  const { memory, probe } = new WebAssembly.Instance(module).exports;
  const packed = probe();
  const size = Number(packed >> 32n);
  const pointer = Number(packed & 0xffffffffn);
  if (!pointer || size <= 0 || size > 16384) throw new Error("Invalid measurement range");
  const record = new Uint8Array(memory.buffer, pointer, size);
  const measurements = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(record));
  return { measurements, linearBytes: memory.buffer.byteLength };
}

self.onmessage = async ({ data }) => {
  try {
    postMessage(await measure(data));
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
