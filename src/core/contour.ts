import { type Mask, type Raster, fillHoles, largestComponent, labelComponents, maskArea } from './raster';
import { signedDistance, thresholdField, closeMask, squaredDistance, invertMask } from './distance';
import {
  alphaCoverage, coverageFromMask, selectParts, bridgeParts, isoContour, roundedRect, maskOutline, decodeRle,
  fitRectangle, rectFitPath, fitQuad, offsetPolygon,
} from './shape';
import { transformPoints, flattenClosedPath, type Coord, type Pt, type Affine } from './geometry';
import type { RegionSource } from './project';
import { resampleClosed, gaussianClosed, tangentsClosed, detectCorners, fitG1Closed, selfIntersects } from './spline';
import { planMinimal } from './min-fit';

export interface CutShapeOptions {
  /** Kaynak raster pikseli / mm (öğenin baskı ölçeğinde). */
  pxPerMm: number;
  alphaThreshold: number;
  /** İşaretli; pozitif dışarı. */
  offsetMm: number;
  /** Sıkılığı araç seçer: girintileri köprülemenin kazandırdığı noktayla eklediği alanı tartar. `closingMm` yok sayılır. */
  autoClosing?: boolean;
  /** Sıkılık: 2r'den dar girintiler köprülenir. */
  closingMm: number;
  /** Dışbükey köşe yuvarlama; yalnızca max(0, offset)'ten büyükse etkili. */
  cornerRadiusMm: number;
  /** Dikdörtgen şekillerin (opak PNG, kart, fotoğraf) köşe yarıçapı; 0 = 4 sivri köşe. */
  rectCornerRadiusMm: number;
  smoothMm: number;
  /** Fit toleransı (en büyük sapma). */
  simplifyMm: number;
  /** Bu açıdan sivri köşeler korunur; 0 = kapalı. */
  cornerAngleDeg: number;
  /** Ana parçaya bu mesafedeki parçalar köprülenir; 0 = yalnızca en büyük parça. */
  bridgeMm: number;
  minPartRatio: number;
  /** Çizime yakınlık ölçümü eşiği; 0 = ölçme. */
  tightMm: number;
  maxWorkSize?: number;
  workPxPerMm?: number;
}

export interface Clearance { minMm: number; insideRatio: number; worst: Pt | null }
export interface CutShape {
  /** Kaynak raster pikselinde kapalı, tutamaçlı yol. */
  points: Pt[];
  extraPartsRatio: number;
  partsBridged: number;
  clearance: Clearance;
  stats: { anchors: number; lines: number; workSize: number; ms: number };
}

export type StickerErrorCode = 'NO_ALPHA' | 'EMPTY' | 'OFFSET_EMPTY';
export class StickerError extends Error {
  constructor(public code: StickerErrorCode, message: string) {
    super(message);
    this.name = 'StickerError';
  }
}

export function isFullyOpaque(r: Raster): boolean {
  for (let i = 3; i < r.data.length; i += 4) if (r.data[i] < 250) return false;
  return true;
}

// Saat yönünde 8 komşu (y aşağı): B, KB, K, KD, D, GD, G, GB
const DX = [-1, -1, 0, 1, 1, 1, 0, -1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];
const dirIndex = (dx: number, dy: number) => {
  for (let d = 0; d < 8; d++) if (DX[d] === dx && DY[d] === dy) return d;
  return -1;
};

/** Moore komşuluk takibi (piksel merkezleri). Eşleştirmede kaba silüet için kullanılır. */
export function traceBoundary(m: Mask): Pt[] {
  const { width: w, height: h, data } = m;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  let start = -1;
  for (let i = 0; i < w * h; i++) if (data[i]) { start = i; break; }
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  const pts: Pt[] = [];
  let x = sx, y = sy;
  let back = 0;
  const limit = 4 * w * h + 8;
  for (let iter = 0; iter < limit; iter++) {
    pts.push({ x, y });
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      const nx = x + DX[d], ny = y + DY[d];
      if (!on(nx, ny)) continue;
      const pd = (back + k - 1) % 8;
      const bx = x + DX[pd], by = y + DY[pd];
      x = nx;
      y = ny;
      back = dirIndex(bx - x, by - y);
      moved = true;
      break;
    }
    if (!moved) break;
    if (x === sx && y === sy) break;
  }
  return pts;
}

function douglasPeucker(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = pts[a], B = pts[b];
    const dx = B.x - A.x, dy = B.y - A.y, len2 = dx * dx + dy * dy;
    let far = -1, fd = eps;
    for (let i = a + 1; i < b; i++) {
      const t = len2 ? Math.max(0, Math.min(1, ((pts[i].x - A.x) * dx + (pts[i].y - A.y) * dy) / len2)) : 0;
      const d = Math.hypot(pts[i].x - A.x - t * dx, pts[i].y - A.y - t * dy);
      if (d > fd) { fd = d; far = i; }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

export function simplifyClosed(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 4) return pts.slice();
  let far = 0, fd = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const a = douglasPeucker(pts.slice(0, far + 1), eps);
  const b = douglasPeucker([...pts.slice(far), pts[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

/** Bölge maskesinin bbox-yerel tasarım pikselinde sade dış hattı (kırpma ve önizleme için). */
export function regionOutline(region: RegionSource): Pt[] {
  const mask = decodeRle(region.rle, region.bbox.w, region.bbox.h);
  return simplifyClosed(maskOutline(largestComponent(mask).mask), 0.5);
}

interface WorkGrid { f: number; padPx: number; pxPerMmW: number }

/** Çalışma çözünürlüğü: 32 px/mm, 1024 px tavan (kesim payı varsa 768 yeter), asla büyütme; en büyük yarıçap kadar pad. */
function workGrid(long: number, o: CutShapeOptions): WorkGrid {
  const padMm = Math.max(o.autoClosing ? Math.max(...closingChoices(o.offsetMm)) : o.closingMm, o.bridgeMm, Math.max(0, o.offsetMm), o.cornerRadiusMm, 0) + 0.1;
  const padRaw = padMm * o.pxPerMm;
  const target = Math.min(o.maxWorkSize ?? (o.autoClosing && o.offsetMm >= 0.5 ? 768 : 1024), (o.workPxPerMm ?? 32) * (long / o.pxPerMm + 2 * padMm));
  const f = Math.min(1, target / (long + 2 * padRaw));
  return { f, padPx: Math.ceil(padRaw * f), pxPerMmW: o.pxPerMm * f };
}

function countLines(path: Pt[]): number {
  let lines = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[(i + 1) % path.length];
    if (!a.handleOut && !b.handleIn) lines++;
  }
  return lines;
}

function rectShape(w: number, h: number, o: CutShapeOptions, started: number): CutShape {
  const points = roundedRect(w, h, o.offsetMm * o.pxPerMm, o.rectCornerRadiusMm * o.pxPerMm);
  if (!points.length) throw new StickerError('OFFSET_EMPTY', 'İçe ofset sticker boyutundan büyük; kesim çizgisi oluşturulamadı.');
  return {
    points, extraPartsRatio: 0, partsBridged: 0,
    clearance: { minMm: o.offsetMm, insideRatio: o.offsetMm < 0 ? 1 : 0, worst: null },
    stats: { anchors: points.length, lines: countLines(points), workSize: Math.max(w, h), ms: performance.now() - started },
  };
}

/** Alan değerini sürekli koordinatta çift doğrusal örnekler (piksel merkezleri i+0.5). */
function sampleField(field: Float32Array, w: number, h: number, x: number, y: number): number {
  const u = Math.min(Math.max(x - 0.5, 0), w - 1), v = Math.min(Math.max(y - 0.5, 0), h - 1);
  const i0 = Math.min(Math.floor(u), w - 2), j0 = Math.min(Math.floor(v), h - 2);
  const fx = u - i0, fy = v - j0;
  const f00 = field[j0 * w + i0], f10 = field[j0 * w + i0 + 1], f01 = field[(j0 + 1) * w + i0], f11 = field[(j0 + 1) * w + i0 + 1];
  return (f00 * (1 - fx) + f10 * fx) * (1 - fy) + (f01 * (1 - fx) + f11 * fx) * fy;
}

/** Kesim yolunun çizime göre işaretli uzaklığı (içeride negatif), çalışma pikselinde ölçülür. */
function measureClearance(art: Mask, path: Pt[], grid: WorkGrid, o: CutShapeOptions): Clearance {
  if (!(o.tightMm > 0) || path.length < 3) return { minMm: Infinity, insideRatio: 0, worst: null };
  const { width: w, height: h } = art;
  const artSdf = signedDistance(art);
  // Düz kısımlarda seyrek kalmasın diye 1 px adımla yeniden örnekle (ince çıkıntılar atlanmasın).
  const flat = resampleClosed(flattenClosedPath(path, 0.25), 1);
  let inside = 0, min = Infinity, worst: Pt | null = null;
  for (const p of flat) {
    const d = sampleField(artSdf, w, h, p.x, p.y);
    if (d < 0) inside++;
    if (d < min) { min = d; worst = p; }
  }
  return { minMm: min / grid.pxPerMmW, insideRatio: flat.length ? inside / flat.length : 0, worst };
}

/**
 * Otomatik sıkılıkta denenen kapama yarıçapları (mm). Kesimin iç bükeyi en az (kapama − ofset) yarıçaplıdır; ilki
 * makinenin dönebileceği en dar iç bükeyi verir. Beyaz kenar yoksa girintide zemin görüneceği için üst sınır düşüktür.
 */
function closingChoices(offsetMm: number): number[] {
  const o = Math.max(0, offsetMm);
  return (o >= 0.5 ? [0.8, 1.5, 3, 5] : [0.8, 1.5, 2.5]).map((c) => o + c);
}
/** Kesime eklenen alanın (kesim alanına oranı) nokta cinsinden bedeli. */
const extraAreaCost = (offsetMm: number) => 30 + 60 * (1 - Math.min(1, Math.max(0, offsetMm)));
/** Nokta tahmininin (planMinimal) gerçek sayının üstünde kalabileceği pay. */
const ESTIMATE_ERROR = 2;
/** Kesim makinesinin rahat döndüğü en küçük yarıçap ve sığmayan sivri şekiller için gevşetilmiş halleri (mm). */
const MIN_RADII = [0.5, 0.25, 0.12];

interface Outline { points: Coord[]; area: number; others: number[] }

/** Çizimin ofsetli hattını `closing` kadar kapatılmış olarak çıkarır (hepsi çalışma pikseli). */
function closedOutline(reach2: Float32Array, w: number, h: number, closing: number, offset: number): Outline {
  // Kapalı şeklin ofsetlisi = c kadar genişletilmişin tümleyenine en az (c − ofset) uzak noktalar.
  const c = Math.round(closing - 0.5) + 0.5; // yarım piksel: düz kenarda eşik tam piksel sınırına gelir
  const grown = fillHoles(thresholdField(reach2, w, h, c * c)), inner = squaredDistance(invertMask(grown));
  for (let i = 0; i < inner.length; i++) inner[i] = -Math.sqrt(inner[i]);
  const iso = isoContour(inner, w, h, offset - c);
  return { points: iso.points, area: iso.area, others: iso.otherAreas };
}

/** Kontur örneklerini eşit aralar ve Gauss ile yumuşatır; kendini kesiyorsa σ düşürülür. */
function smoothOutline(points: Coord[], step: number, sigma: number): { points: Coord[]; sigma: number } {
  const resampled = resampleClosed(points, step);
  let s = Math.max(sigma, 1), smooth = gaussianClosed(resampled, s / step);
  while (s > 1 && selfIntersects(smooth)) {
    s = Math.max(1, s / 2);
    smooth = gaussianClosed(resampled, s / step);
  }
  return { points: smooth, sigma: s };
}

/** Sapma sınırı (mm): dışarı `simplifyMm` kadar serbest, çizime doğru ofsetin beşte birinden (en az 0.05) fazla değil. */
function tolerances(o: CutShapeOptions): { inward: number; outward: number } {
  return { outward: o.simplifyMm, inward: Math.min(o.simplifyMm, Math.max(0.05, 0.2 * o.offsetMm)) };
}

/** Çalışma ızgarasındaki (pad'li) maskeden kesim yolu üretir; sonuç çalışma pikselindedir. */
function cutFromWork(m0: Mask, grid: WorkGrid, o: CutShapeOptions, started: number): CutShape {
  const { width: w, height: h } = m0;
  const px = (mm: number) => mm * grid.pxPerMmW;
  const parts = selectParts(m0, o.minPartRatio);
  if (!parts.kept) throw new StickerError('EMPTY', 'Bu PNG tamamen şeffaf, kesilecek bir şekil yok.');
  const art = fillHoles(parts.mask); // çizim silüeti
  const offsetPx = px(o.offsetMm), cornerPx = px(o.cornerRadiusMm);
  let dropped = parts.droppedRatio, bridged = 0;
  const finish = (path: Pt[]): CutShape => ({
    points: path, extraPartsRatio: dropped, partsBridged: bridged, clearance: measureClearance(art, path, grid, o),
    stats: { anchors: path.length, lines: countLines(path), workSize: Math.max(w, h), ms: performance.now() - started },
  });

  // Düz kenarlı dikdörtgen (kart, fotoğraf; döndürülmüş de olabilir): 4 köşe noktası, düz kenar.
  const card = (path: Pt[]): CutShape => {
    if (!path.length) throw new StickerError('OFFSET_EMPTY', 'İçe ofset sticker boyutundan büyük; kesim çizgisi oluşturulamadı.');
    return finish(path);
  };
  const rect = fitRectangle(art, Math.max(px(0.15), 1.5));
  if (rect) return card(rectFitPath(rect, offsetPx, px(o.rectCornerRadiusMm)));

  const roundsCorners = cornerPx > Math.max(0, offsetPx) + 0.5, auto = !!o.autoClosing && !roundsCorners;
  if (auto) {
    // Elle çizilmiş kart: kenar dalgası kesim payının üçte birini geçmiyorsa dört köşe yeter.
    const margin = Math.min(1, Math.max(0, o.offsetMm));
    const quad = fitQuad(art, { bulge: px(Math.max(0.05, 0.35 * margin)), gap: px(0.4 + 0.8 * margin), corner: px(0.8 + 1.7 * margin), square: 1.5 });
    if (quad) return card(quad.rect ? rectFitPath(quad.rect, offsetPx, px(o.rectCornerRadiusMm)) : offsetPolygon(quad.corners, offsetPx));
  }

  const closingPx = auto ? px(1) : px(o.closingMm);
  let shape = art;
  if (!auto || labelComponents(art).areas.length > 2) {
    if (closingPx >= 0.5) shape = closeMask(art, closingPx);
    if (labelComponents(shape).areas.length > 2) {
      const bridgePx = px(o.bridgeMm);
      if (bridgePx > 0) {
        const b = bridgeParts(shape, bridgePx);
        shape = b.mask; bridged = b.bridged; dropped = Math.max(dropped, b.droppedRatio);
      }
      if (labelComponents(shape).areas.length > 2) {
        const lc = largestComponent(shape);
        dropped = Math.max(dropped, lc.otherAreas.reduce((a, b) => Math.max(a, b), 0) / lc.area);
        shape = lc.mask;
      }
    }
    shape = fillHoles(shape);
  }

  // Dışarı sapma içeri sapmadan serbestse hat farkın yarısı kadar dışarı alınır; uydurma iki yana eşit çalışır.
  const allowed = tolerances(o), free = o.cornerAngleDeg > 0 ? 0 : (allowed.outward - allowed.inward) / 2;
  const tolerance = o.cornerAngleDeg > 0 ? o.simplifyMm : (allowed.outward + allowed.inward) / 2;
  const level = offsetPx + px(free);
  let outlines: Outline[];
  if (auto) {
    const reach2 = squaredDistance(shape);
    outlines = closingChoices(o.offsetMm).map((c) => closedOutline(reach2, w, h, px(c), level)).filter((q) => q.points.length > 0);
  } else {
    const sdf = signedDistance(shape);
    let field: Float32Array = sdf, at = level;
    if (roundsCorners) {
      const eroded = thresholdField(sdf, w, h, offsetPx - cornerPx);
      if (!maskArea(eroded)) throw new StickerError('OFFSET_EMPTY', 'İçe ofset ve köşe yuvarlama şekli tamamen siliyor; değerleri azaltın.');
      field = squaredDistance(eroded);
      for (let i = 0; i < field.length; i++) field[i] = Math.sqrt(field[i]);
      at = cornerPx + px(free);
    }
    const iso = isoContour(field, w, h, at);
    outlines = iso.points.length ? [{ points: iso.points, area: iso.area, others: iso.otherAreas }] : [];
  }
  if (!outlines.length) throw new StickerError('OFFSET_EMPTY', 'İçe ofset sticker şeklini tamamen siliyor; değeri azaltın.');

  // Vektör aşaması (milimetre): en az nokta isteyen hat, eklediği alanın bedeliyle birlikte
  const step = Math.max(px(0.1), 1), toPx = (p: Coord): Coord => ({ x: px(p.x), y: px(p.y) });
  const smallest = Math.min(...outlines.map((q) => q.area));
  const plans = outlines.map((outline) => {
    const smooth = smoothOutline(outline.points, step, px(o.smoothMm));
    const plan = o.cornerAngleDeg > 0 ? null : planMinimal(smooth.points.map((p) => ({ x: p.x / grid.pxPerMmW, y: p.y / grid.pxPerMmW })), Math.max(tolerance, 0.3 / grid.pxPerMmW));
    return { outline, smooth, plan, cost: (plan?.nodes ?? 0) + extraAreaCost(o.offsetMm) * (outline.area / smallest - 1) };
  }).sort((a, b) => a.cost - b.cost);
  const partsOf = (q: Outline) => { dropped = Math.max(dropped, q.others.reduce((a, b) => Math.max(a, b), 0) / q.area); };
  for (const minRadius of MIN_RADII) {
    let best: { path: Pt[]; outline: Outline; cost: number } | null = null;
    // Tahmin bir iki nokta yanılabilir: ilk iki aday gerçekten uydurulup karşılaştırılır.
    for (const { outline, plan, cost } of plans.slice(0, minRadius === MIN_RADII[0] ? 2 : 1)) {
      if (best && cost - ESTIMATE_ERROR >= best.cost) break;
      const fit = plan?.fit(minRadius);
      if (!plan || !fit) continue;
      const real = cost - plan.nodes + fit.path.length;
      if (!best || real < best.cost) best = { path: fit.path, outline, cost: real };
    }
    if (!best) continue;
    partsOf(best.outline);
    return finish(best.path.map((p) => ({ ...toPx(p), ...(p.handleIn ? { handleIn: toPx(p.handleIn) } : {}), ...(p.handleOut ? { handleOut: toPx(p.handleOut) } : {}) })));
  }

  // Köşe koruma açık ya da en az noktalı çözüm bulunamadı: açgözlü uydurma her zaman sonuç verir.
  const { outline, smooth } = plans[0], tangents = tangentsClosed(smooth.points);
  const rRound = Math.max(offsetPx, cornerPx, closingPx, 0);
  const reach = Math.ceil((Math.max(rRound * Math.PI / 2, px(0.5)) + 2 * smooth.sigma) / step);
  const corners = o.cornerAngleDeg > 0 ? detectCorners(smooth.points, tangents, o.cornerAngleDeg, reach, 3 * rRound + step) : [];
  partsOf(outline);
  return finish(fitG1Closed(smooth.points, tangents, Math.max(px(tolerance), 0.3), corners));
}

function toSource(shape: CutShape, grid: WorkGrid): CutShape {
  const m: Affine = [1 / grid.f, 0, 0, 1 / grid.f, -grid.padPx / grid.f, -grid.padPx / grid.f];
  return {
    ...shape,
    points: transformPoints(m, shape.points),
    clearance: { ...shape.clearance, worst: shape.clearance.worst ? transformPoints(m, [shape.clearance.worst])[0] : null },
  };
}

/** Sticker PNG'sinden kesim yolu (kaynak raster pikselinde). Tamamen opak PNG ya da dikdörtgen silüet → dikdörtgen. */
export function stickerCutShape(r: Raster, o: CutShapeOptions): CutShape {
  const started = performance.now();
  if (isFullyOpaque(r)) return rectShape(r.width, r.height, o, started);
  const grid = workGrid(Math.max(r.width, r.height), o);
  const m0 = alphaCoverage(r, o.alphaThreshold, grid.f, grid.padPx);
  return toSource(cutFromWork(m0, grid, o, started), grid);
}

/** Tasarım bölgesi maskesinden (bbox-yerel piksel) kesim yolu. Bbox'ın ≥ %99'unu dolduran maske dikdörtgen sayılır. */
export function cutShapeFromMask(mask: Mask, o: CutShapeOptions): CutShape {
  const started = performance.now();
  const area = maskArea(mask);
  if (!area) throw new StickerError('EMPTY', 'Bölge boş; kesilecek bir şekil yok.');
  if (area >= 0.99 * mask.width * mask.height) return rectShape(mask.width, mask.height, o, started);
  const grid = workGrid(Math.max(mask.width, mask.height), o);
  const m0 = coverageFromMask(mask, grid.f, grid.padPx);
  return toSource(cutFromWork(m0, grid, o, started), grid);
}
