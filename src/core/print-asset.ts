import type { PdfAsset } from './pdf';
import type { BBox, Raster } from './raster';
import { createRaster, downscaleRaster } from './render';
import { encodePngRgba } from './png-encode';

/** Baskıya giden sticker görsellerinin çözünürlüğü: gözle ve baskı makinesiyle ayırt edilebilenin üstünde. */
export const PRINT_DPI = 600;
/** Bu orandan az küçültme dosyayı kayda değer azaltmaz, çizimi boşuna yumuşatır. */
const WORTHWHILE = 0.75;

function opaqueBox(r: Raster): BBox | null {
  let x0 = r.width, y0 = r.height, x1 = -1, y1 = -1;
  for (let y = 0; y < r.height; y++) for (let x = 0, o = y * r.width * 4 + 3; x < r.width; x++, o += 4) {
    if (!r.data[o]) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Sticker'ın PDF/SVG'ye gömülecek hali: saydam kenarı kırpılır, baskı ölçüsünde PRINT_DPI'ın üstü atılır.
 * Kazanç yoksa özgün PNG olduğu gibi kullanılır. `mmPerPx`: öğenin en büyük kullanımında bir PNG pikselinin boyu.
 */
export function printAsset(f: { bytes: Uint8Array; width: number; height: number; raster: Raster }, mmPerPx: number): PdfAsset {
  const original: PdfAsset = { bytes: f.bytes, width: f.width, height: f.height };
  const k = f.width / f.raster.width; // raster pikseli → PNG pikseli
  const scale = (PRINT_DPI / 25.4) * mmPerPx * k; // raster → baskı pikseli
  if (k > 1 && scale > 1) return original; // çözümleme rasteri baskıya yetmiyor
  const box = opaqueBox(f.raster);
  if (!box) return original;
  const shrink = scale <= WORTHWHILE, crops = box.w * box.h < 0.8 * f.raster.width * f.raster.height;
  if (!shrink && !crops && k === 1) return original;
  const cut = createRaster(box.w, box.h);
  for (let y = 0; y < box.h; y++) {
    const from = ((box.y + y) * f.raster.width + box.x) * 4;
    cut.data.set(f.raster.data.subarray(from, from + box.w * 4), y * box.w * 4);
  }
  const image = shrink ? downscaleRaster(cut, scale) : cut;
  return { bytes: encodePngRgba(image), width: f.width, height: f.height, box: { x: box.x * k, y: box.y * k, w: box.w * k, h: box.h * k } };
}
