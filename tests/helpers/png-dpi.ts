import { crc32 } from 'node:zlib';

/** PNG'ye pHYs parçası ekler (Procreate'in dpi bilgisi gibi). pngjs dpi yazmaz. */
export function withDpi(png: Uint8Array, dpi: number, dpiY = dpi, unit = 1): Uint8Array {
  const chunk = new Uint8Array(21), v = new DataView(chunk.buffer);
  v.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);
  v.setUint32(8, Math.round(dpi / 0.0254)); v.setUint32(12, Math.round(dpiY / 0.0254));
  chunk[16] = unit;
  v.setUint32(17, crc32(chunk.subarray(4, 17)));
  const at = 33; // imza (8) + IHDR (25)
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, at)); out.set(chunk, at); out.set(png.subarray(at), at + chunk.length);
  return out;
}

/** Yalnızca başlığı gerçek olan PNG: imza + IHDR + IEND (ölçü okuma testleri için). */
export function pngHeader(width: number, height: number): Uint8Array {
  const out = new Uint8Array(45), v = new DataView(out.buffer);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  v.setUint32(8, 13); out.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width); v.setUint32(20, height); out.set([8, 6, 0, 0, 0], 24);
  v.setUint32(29, crc32(out.subarray(12, 29)));
  out.set([0x49, 0x45, 0x4e, 0x44], 37); v.setUint32(41, crc32(out.subarray(37, 41)));
  return out;
}
