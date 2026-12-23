export interface PageSizeMm { widthMm: number; heightMm: number }

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PHYS = 0x70485973, IDAT = 0x49444154;
/** Altındaki değerler (72, 132…) ekran çözünürlüğüdür; baskı ölçüsü taşımaz. */
const MIN_PX_PER_M = 150 / 0.0254;
/** mm ile kurulan tuvalde yuvarlama payı en çok yarım pikseldir. */
const TOLERANCE_PX = 0.6;

/**
 * Tasarım PNG'sinin dpi bilgisinden (pHYs) sayfa ölçüsü. Yalnızca iki kenar da tam milimetreye oturuyorsa
 * güvenilir: Procreate'te 100 × 140 mm kurulan tuval 1378×1929 px çıkar. Piksel ile kurulmuş tuvallerde
 * (1600×2800, 350 dpi → 116.1 × 203.2 mm) dpi gerçek baskı ölçüsünü söylemez; null döner.
 */
export function pngPageMm(bytes: Uint8Array): PageSizeMm | null {
  if (bytes.length < 33 || SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = view.getUint32(at + 4);
    if (type === IDAT) return null;
    if (type !== PHYS) continue;
    if (at + 21 > bytes.length) return null;
    const pxPerM = view.getUint32(at + 8);
    if (pxPerM !== view.getUint32(at + 12) || bytes[at + 16] !== 1 || pxPerM < MIN_PX_PER_M) return null;
    const mm = (px: number) => {
      const exact = (px * 1000) / pxPerM, whole = Math.round(exact);
      return Math.abs(exact - whole) * pxPerM <= TOLERANCE_PX * 1000 ? whole : 0;
    };
    const widthMm = mm(width), heightMm = mm(height);
    return widthMm && heightMm ? { widthMm, heightMm } : null;
  }
  return null;
}
