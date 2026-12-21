/**
 * Returns true iff the byte buffer starts with the RFC 1952 gzip magic header (0x1f 0x8b).
 */
export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Decompresses a byte buffer using DecompressionStream('gzip') ONLY if the first
 * two bytes match the gzip magic header (0x1f 0x8b). If the server or CDN already
 * transparently decoded Content-Encoding: gzip, the raw bytes pass through untouched.
 */
export async function decompressIfGzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isGzipBytes(bytes)) {
    return bytes;
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream no está disponible para descomprimir gzip.');
  }

  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  // Copy into a fresh tightly-sized ArrayBuffer so WritableStream never receives a shared/offset view
  const inputCopy = new Uint8Array(bytes.byteLength);
  inputCopy.set(bytes);
  const writePromise = writer.write(inputCopy).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        totalLength += value.byteLength;
      }
    }
    await writePromise;
  } catch (err) {
    try {
      await writePromise;
    } catch {
      // Ignore secondary close error after decompression failure
    }
    throw err;
  }

  if (chunks.length === 1) {
    return chunks[0];
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return merged;
}
