import type { Raster } from '../../src/core/raster';
import { type Affine, invert } from '../../src/core/geometry';

/** Alan ortalamalı (n×n alt örnek) src-over çizim: gerçek çizim programı çıktısı gibi yumuşak kenar verir. */
export function drawSmooth(dst: Raster, src: Raster, m: Affine, n = 4): void {
  const inv = invert(m);
  const xs = [0, src.width].flatMap((x) => [0, src.height].map((y) => m[0] * x + m[2] * y + m[4]));
  const ys = [0, src.width].flatMap((x) => [0, src.height].map((y) => m[1] * x + m[3] * y + m[5]));
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(dst.width, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(dst.height, Math.ceil(Math.max(...ys)));
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const px = x + (i + 0.5) / n, py = y + (j + 0.5) / n;
      const u = Math.floor(inv[0] * px + inv[2] * py + inv[4]), v = Math.floor(inv[1] * px + inv[3] * py + inv[5]);
      if (u < 0 || v < 0 || u >= src.width || v >= src.height) continue;
      const o = (v * src.width + u) * 4, al = src.data[o + 3] / 255;
      r += src.data[o] * al; g += src.data[o + 1] * al; b += src.data[o + 2] * al; a += al;
    }
    if (!a) continue;
    const q = n * n, o = (y * dst.width + x) * 4, k = 1 - a / q;
    dst.data[o] = r / q + dst.data[o] * k; dst.data[o + 1] = g / q + dst.data[o + 1] * k; dst.data[o + 2] = b / q + dst.data[o + 2] * k;
    dst.data[o + 3] = 255;
  }
}
