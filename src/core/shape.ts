import { type Mask, type Raster, createMask, labelComponents, largestComponent } from './raster';
import { squaredDistance, closeMask, thresholdField } from './distance';
import type { Pt, Coord } from './geometry';

/**
 * Raster şekil aşaması: alfa → kapsama maskesi → parça seçimi/köprüleme → uzaklık alanı → alt piksel kontur.
 * Tüm birimler çalışma pikseli; mm dönüşümünü contour.ts yapar.
 */

/** Alfa kanalını f oranında kutu filtreyle küçültür; blok ortalaması eşiği geçen pikseller dolu olur. Çevresine pad ekler. */
export function alphaCoverage(r: Raster, threshold: number, f: number, pad: number): Mask {
  const w2 = Math.max(1, Math.round(r.width * f)), h2 = Math.max(1, Math.round(r.height * f));
  const out = createMask(w2 + 2 * pad, h2 + 2 * pad);
  const sx = r.width / w2, sy = r.height / h2;
  for (let y = 0; y < h2; y++) {
    const v0 = Math.floor(y * sy), v1 = Math.max(v0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w2; x++) {
      const u0 = Math.floor(x * sx), u1 = Math.max(u0 + 1, Math.floor((x + 1) * sx));
      let sum = 0, n = 0;
      for (let v = v0; v < v1; v++) {
        let o = (v * r.width + u0) * 4 + 3;
        for (let u = u0; u < u1; u++, o += 4) { sum += r.data[o]; n++; }
      }
      out.data[(y + pad) * out.width + x + pad] = sum >= threshold * n ? 1 : 0;
    }
  }
  return out;
}

export interface PartsResult { mask: Mask; kept: number; droppedRatio: number }

/** En büyük parçaya göre minPartRatio'dan küçük parçaları atar. droppedRatio = atılan en büyük parça / ana parça. */
export function selectParts(m: Mask, minPartRatio: number): PartsResult {
  const { labels, areas } = labelComponents(m);
  let best = 0;
  for (let k = 1; k < areas.length; k++) if (areas[k] > areas[best]) best = k;
  const mask = createMask(m.width, m.height);
  if (!best) return { mask, kept: 0, droppedRatio: 0 };
  const main = areas[best];
  const keep = new Uint8Array(areas.length);
  let kept = 0, maxDropped = 0;
  for (let k = 1; k < areas.length; k++) {
    if (areas[k] >= minPartRatio * main) { keep[k] = 1; kept++; } else if (areas[k] > maxDropped) maxDropped = areas[k];
  }
  for (let i = 0; i < labels.length; i++) mask.data[i] = keep[labels[i]];
  return { mask, kept, droppedRatio: maxDropped / main };
}

export interface BridgeResult { mask: Mask; bridged: number; droppedRatio: number }

/**
 * Ana parçaya en fazla bridgePx uzaklıktaki parçaları, yalnızca aralarındaki boyunda dolgu yaparak ana parçaya bağlar.
 * Daha uzaktaki parçalar atılır. Maske, bridgePx/2 kadar pad'lenmiş olmalı.
 */
export function bridgeParts(m: Mask, bridgePx: number): BridgeResult {
  const { labels, areas } = labelComponents(m);
  const order = areas.map((_, k) => k).filter((k) => k > 0).sort((a, b) => areas[b] - areas[a]);
  if (order.length < 2) return { mask: { width: m.width, height: m.height, data: m.data.slice() }, bridged: 0, droppedRatio: 0 };
  const n = m.width * m.height;
  const partMask = (k: number): Mask => {
    const p = createMask(m.width, m.height);
    for (let i = 0; i < n; i++) p.data[i] = labels[i] === k ? 1 : 0;
    return p;
  };
  const main = order[0];
  const dMain = squaredDistance(partMask(main));
  const gap = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const k = labels[i];
    if (!k || k === main) continue;
    const g = gap.get(k);
    if (g === undefined || dMain[i] < g) gap.set(k, dMain[i]);
  }
  const keptParts: number[] = [main];
  let maxGap = 0, maxDropped = 0;
  for (const k of order.slice(1)) {
    const g = Math.sqrt(gap.get(k) ?? Infinity);
    if (g <= bridgePx) { keptParts.push(k); if (g > maxGap) maxGap = g; } else if (areas[k] > maxDropped) maxDropped = areas[k];
  }
  const kept = createMask(m.width, m.height);
  const keep = new Uint8Array(areas.length);
  for (const k of keptParts) keep[k] = 1;
  for (let i = 0; i < n; i++) kept.data[i] = keep[labels[i]];
  const droppedRatio = maxDropped / areas[main];
  if (keptParts.length < 2) return { mask: kept, bridged: 0, droppedRatio };
  const fields = keptParts.map((k) => (k === main ? dMain : squaredDistance(partMask(k))));
  // Kapama yarıçapı: düz kenarlar için aralığın yarısı yeter; dışbükey parçalarda boyun aşınır, bağlanana dek büyüt.
  let R = Math.ceil(maxGap / 2) + 1;
  for (let attempt = 0; attempt < 5; attempt++) {
    const closed = closeMask(kept, R);
    const limit = (R + 1) * (R + 1);
    const result = createMask(m.width, m.height);
    result.data.set(kept.data);
    for (let i = 0; i < n; i++) {
      if (!closed.data[i] || result.data[i]) continue;
      let near = 0;
      for (const d of fields) if (d[i] <= limit && ++near >= 2) break;
      if (near >= 2) result.data[i] = 1;
    }
    const grown = Math.min(Math.max(bridgePx, R), Math.ceil(R * 1.5));
    if (labelComponents(result).areas.length - 1 === 1 || grown === R) {
      return { mask: result, bridged: keptParts.length - 1, droppedRatio };
    }
    R = grown;
  }
  return { mask: kept, bridged: 0, droppedRatio };
}

/** Çatlak kenarı: a dolu piksel, b hemen yanındaki boş piksel (4 komşu); (vx, vy) kenarın başladığı piksel köşesi. */
export interface CrackEdge { ax: number; ay: number; bx: number; by: number; vx: number; vy: number }

// Yönler saat yönünde (ekranda y aşağı): D, G, B, K
const DIR_X = [1, 0, -1, 0], DIR_Y = [0, 1, 0, -1];
// Köşe noktası v=(vx,vy) pikselin sol üst köşesi; yöne göre ön-sol ve ön-sağ pikseller
const FL_X = [0, 0, -1, -1], FL_Y = [-1, 0, 0, -1];
const FR_X = [0, -1, -1, 0], FR_Y = [0, 0, -1, -1];

/** İlk dolu pikselin parçasının dış sınırını, dolu taraf sağda kalacak şekilde piksel köşelerinden izler (8 komşuluk). */
export function traceCrack(m: Mask): CrackEdge[] {
  const { width: w, height: h, data } = m;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  let start = -1;
  for (let i = 0; i < w * h; i++) if (data[i]) { start = i; break; }
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  const edges: CrackEdge[] = [];
  let vx = sx, vy = sy, d = 0;
  const limit = 4 * w * h + 8;
  for (let iter = 0; iter < limit; iter++) {
    edges.push({ ax: vx + FR_X[d], ay: vy + FR_Y[d], bx: vx + FL_X[d], by: vy + FL_Y[d], vx, vy });
    vx += DIR_X[d];
    vy += DIR_Y[d];
    if (on(vx + FL_X[d], vy + FL_Y[d])) d = (d + 3) % 4;
    else if (!on(vx + FR_X[d], vy + FR_Y[d])) d = (d + 1) % 4;
    if (vx === sx && vy === sy && d === 0) break;
  }
  return edges;
}

export interface IsoResult { points: Pt[]; area: number; otherAreas: number[] }

/** `field ≤ level` bölgesinin en büyük parçasının alt piksel hassasiyetli kapalı konturu (saat yönü, y aşağı). */
export function isoContour(field: ArrayLike<number>, width: number, height: number, level: number): IsoResult {
  const { mask, area, otherAreas } = largestComponent(thresholdField(field, width, height, level));
  if (!area) return { points: [], area: 0, otherAreas };
  const points: Pt[] = [];
  for (const e of traceCrack(mask)) {
    const fa = field[e.ay * width + e.ax];
    const inside = e.bx >= 0 && e.by >= 0 && e.bx < width && e.by < height;
    const fb = inside ? field[e.by * width + e.bx] : NaN;
    let t = fb > fa ? (level - fa) / (fb - fa) : 0.5;
    if (!(t >= 0)) t = 0; else if (t > 1) t = 1;
    points.push({ x: e.ax + 0.5 + t * (e.bx - e.ax), y: e.ay + 0.5 + t * (e.by - e.ay) });
  }
  return { points, area, otherAreas };
}

/** Maskenin ilk parçasının piksel köşelerinden geçen dış hattı (ardışık köşe noktaları, saat yönü). */
export function maskOutline(m: Mask): Pt[] {
  return traceCrack(m).map((e) => ({ x: e.vx, y: e.vy }));
}

/** İkili maskeyi f oranında kutu filtreyle küçültür (kapsama ≥ %50 dolu) ve pad ekler. f = 1 → kopya + pad. */
export function coverageFromMask(m: Mask, f: number, pad: number): Mask {
  const w2 = Math.max(1, Math.round(m.width * f)), h2 = Math.max(1, Math.round(m.height * f));
  const out = createMask(w2 + 2 * pad, h2 + 2 * pad);
  const sx = m.width / w2, sy = m.height / h2;
  for (let y = 0; y < h2; y++) {
    const v0 = Math.floor(y * sy), v1 = Math.max(v0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w2; x++) {
      const u0 = Math.floor(x * sx), u1 = Math.max(u0 + 1, Math.floor((x + 1) * sx));
      let sum = 0, n = 0;
      for (let v = v0; v < v1; v++) for (let u = u0; u < u1; u++) { sum += m.data[v * m.width + u]; n++; }
      out.data[(y + pad) * out.width + x + pad] = sum * 2 >= n ? 1 : 0;
    }
  }
  return out;
}

/** Kenar ekseni (ux, uy), dik eksen (-uy, ux) ve bu eksenlerde [umin, umax] × [vmin, vmax]. */
export interface RectFit { ux: number; uy: number; umin: number; umax: number; vmin: number; vmax: number }

function convexHull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Dışbükey gövdeyi çevreleyen en küçük alanlı dikdörtgen (kenarlarından biri gövdenin bir kenarına yaslanır). */
function minAreaRect(hull: [number, number][]): { rect: RectFit | null; area: number } {
  let best: RectFit | null = null, bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (const [x, y] of hull) {
      const u = x * ux + y * uy, v = -x * uy + y * ux;
      if (u < umin) umin = u; if (u > umax) umax = u;
      if (v < vmin) vmin = v; if (v > vmax) vmax = v;
    }
    const rectArea = (umax - umin) * (vmax - vmin);
    if (rectArea < bestArea - 1e-9) { bestArea = rectArea; best = { ux, uy, umin, umax, vmin, vmax }; }
  }
  return { rect: best, area: bestArea };
}

/**
 * Silüet düz kenarlı bir dikdörtgense (döndürülmüş olabilir) en küçük alanlı çevreleyen dikdörtgeni döndürür, değilse null.
 * Ölçüt: alan dikdörtgenin ≥ %97'si ve satır/sütun uç piksellerinin hepsi dikdörtgen kenarına `tolPx`'ten yakın.
 * Yuvarlak köşeli kartlar (köşede 0.29·r sapma) ve girintili şekiller bu yüzden reddedilir.
 */
export function fitRectangle(m: Mask, tolPx: number): RectFit | null {
  const { width: w, height: h, data } = m;
  const rowMin = new Int32Array(h).fill(-1), rowMax = new Int32Array(h).fill(-1);
  const colMin = new Int32Array(w).fill(-1), colMax = new Int32Array(w).fill(-1);
  let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!data[y * w + x]) continue;
      area++;
      if (rowMin[y] < 0) rowMin[y] = x;
      rowMax[y] = x;
      if (colMin[x] < 0) colMin[x] = y;
      colMax[x] = y;
    }
  }
  if (area < 64) return null;
  // Piksel karelerinin köşeleri: her satırın uç piksellerinin dış köşeleri gövdeyi belirler.
  const pts: [number, number][] = [];
  for (let y = 0; y < h; y++) {
    if (rowMin[y] < 0) continue;
    pts.push([rowMin[y], y], [rowMin[y], y + 1], [rowMax[y] + 1, y], [rowMax[y] + 1, y + 1]);
  }
  const hull = convexHull(pts);
  if (hull.length < 3) return null;
  const { rect: best, area: bestArea } = minAreaRect(hull);
  if (!best || area < 0.97 * bestArea) return null;
  const { ux, uy, umin, umax, vmin, vmax } = best;
  // Piksel merkezi kenardan 0.5 px (eğik kenarda merdivenle ~0.7 px) içeride durur.
  const limit = tolPx + 0.75;
  const off = (x: number, y: number) => {
    const cx = x + 0.5, cy = y + 0.5;
    const u = cx * ux + cy * uy, v = -cx * uy + cy * ux;
    return Math.min(u - umin, umax - u, v - vmin, vmax - v);
  };
  for (let y = 0; y < h; y++) if (rowMin[y] >= 0 && (off(rowMin[y], y) > limit || off(rowMax[y], y) > limit)) return null;
  for (let x = 0; x < w; x++) if (colMin[x] >= 0 && (off(x, colMin[x]) > limit || off(x, colMax[x]) > limit)) return null;
  return best;
}

export interface QuadLimits {
  /** Çizim kenar doğrusunun dışına en çok bu kadar taşabilir. */
  bulge: number;
  /** Çizimin kenarı doğrudan en çok bu kadar içeride kalabilir; kısa kenarın yirmide birini de geçemez. */
  gap: number;
  /** Köşe ile çizim arasındaki en büyük uzaklık (daha yuvarlak köşeli kart yuvarlak kesilir); kısa kenarın onda birini de geçemez. */
  corner: number;
  /** Köşeleri 90°'ye bu kadar yakınsa gerçek dikdörtgen yapılır. */
  square: number;
}
/** Saat yönünde dört köşe; `rect` köşeler dik ise. */
export interface QuadFit { corners: Coord[]; rect: RectFit | null }

/**
 * Elle çizilmiş kart: kenarları dalgalı ama dört düz kenarla çevrilebilen silüet. fitRectangle'dan farkı, sapmayı
 * piksel düzeyinde değil kesim payı düzeyinde ölçmesi; dalganın her kıvrımını izlemek yerine dört nokta yeter.
 */
export function fitQuad(m: Mask, o: QuadLimits): QuadFit | null {
  const edge = maskOutline(largestComponent(m).mask);
  if (edge.length < 64) return null;
  const { rect } = minAreaRect(convexHull(edge.map((p) => [p.x, p.y])));
  if (!rect) return null;
  const W = rect.umax - rect.umin, H = rect.vmax - rect.vmin;
  const short = Math.min(W, H), gap = Math.min(o.gap, 0.05 * short), corner = Math.min(o.corner, 0.1 * short);
  // Dikdörtgenin kendi ekseninde: kenarlar sırayla üst, sağ, alt, sol; dış yön normal.
  const local = edge.map((p) => ({ x: p.x * rect.ux + p.y * rect.uy - rect.umin, y: -p.x * rect.uy + p.y * rect.ux - rect.vmin }));
  const sides: Coord[][] = [[], [], [], []];
  for (const p of local) {
    const d = [p.y, W - p.x, H - p.y, p.x], k = d.indexOf(Math.min(...d)), along = k % 2 ? p.y / H : p.x / W;
    if (along > 0.12 && along < 0.88) sides[k].push(p);
  }
  if (sides.some((s, k) => s.length < 0.5 * (k % 2 ? H : W))) return null;
  // Kenar doğrusu: yön açısı (0 = eksene paralel) ve dış normal yönünde konum
  const outward = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
  const angles = sides.map((s, k) => {
    const mx = s.reduce((a, p) => a + p.x, 0) / s.length, my = s.reduce((a, p) => a + p.y, 0) / s.length;
    let num = 0, den = 0;
    for (const p of s) { const [t, n] = k % 2 ? [p.y - my, p.x - mx] : [p.x - mx, p.y - my]; num += t * n; den += t * t; }
    return Math.atan(num / den) * (k % 2 ? -1 : 1);
  });
  const mean = (angles[0] * W + angles[2] * W + angles[1] * H + angles[3] * H) / (2 * (W + H));
  const square = angles.every((a) => Math.abs(a - mean) * (180 / Math.PI) <= o.square);
  const lines = sides.map((s, k) => {
    const a = outward[k] + (square ? mean : angles[k]), nx = Math.cos(a), ny = Math.sin(a);
    const depth = s.map((p) => p.x * nx + p.y * ny).sort((p, q) => p - q);
    // Doğru, dalganın ortasında durur; ama çizimin hiçbir yeri dışarı `bulge`dan fazla taşmaz.
    let far = -Infinity;
    for (const p of local) far = Math.max(far, p.x * nx + p.y * ny);
    return { nx, ny, d: Math.max(depth[depth.length >> 1], far - o.bulge) };
  });
  for (const [k, s] of sides.entries()) for (const p of s) if (lines[k].d - (p.x * lines[k].nx + p.y * lines[k].ny) > gap) return null;
  const corners = lines.map((q, k) => {
    const p = lines[(k + 3) % 4], det = p.nx * q.ny - p.ny * q.nx;
    return { x: (p.d * q.ny - q.d * p.ny) / det, y: (q.d * p.nx - p.d * q.nx) / det };
  });
  for (const c of corners) if (!(Math.min(...local.map((p) => Math.hypot(p.x - c.x, p.y - c.y))) <= corner)) return null;
  const back = (p: Coord): Coord => { const u = p.x + rect.umin, v = p.y + rect.vmin; return { x: u * rect.ux - v * rect.uy, y: u * rect.uy + v * rect.ux }; };
  let straight: RectFit | null = null;
  if (square) {
    const c = Math.cos(mean), s = Math.sin(mean), ux = rect.ux * c - rect.uy * s, uy = rect.uy * c + rect.ux * s;
    const us = corners.map(back).map((p) => p.x * ux + p.y * uy), vs = corners.map(back).map((p) => -p.x * uy + p.y * ux);
    straight = { ux, uy, umin: Math.min(...us), umax: Math.max(...us), vmin: Math.min(...vs), vmax: Math.max(...vs) };
  }
  return { corners: corners.map(back), rect: straight };
}

/** Saat yönündeki dışbükey çokgenin kenarlarını `offset` kadar dışarı taşır. */
export function offsetPolygon(corners: Coord[], offset: number): Coord[] {
  const n = corners.length;
  const lines = corners.map((a, i) => {
    const b = corners[(i + 1) % n], l = Math.hypot(b.x - a.x, b.y - a.y), nx = (b.y - a.y) / l, ny = -(b.x - a.x) / l;
    return { nx, ny, d: a.x * nx + a.y * ny + offset };
  });
  const out = lines.map((q, i) => {
    const p = lines[(i + n - 1) % n], det = p.nx * q.ny - p.ny * q.nx;
    return { x: (p.d * q.ny - q.d * p.ny) / det, y: (q.d * p.nx - p.d * q.nx) / det };
  });
  // Şekilden büyük içe ofsette kenarlar ters döner: geriye çokgen kalmamıştır.
  const alive = out.every((a, i) => { const j = (i + 1) % n, b = out[j]; return (b.x - a.x) * (corners[j].x - corners[i].x) + (b.y - a.y) * (corners[j].y - corners[i].y) > 0; });
  return alive ? out : [];
}

/** Bulunan dikdörtgenin kesim yolu: `offset` kadar genişler, `radius` 0 ise 4 sivri köşe ve düz kenar. */
export function rectFitPath(r: RectFit, offset: number, radius: number): Pt[] {
  const local = roundedRect(r.umax - r.umin, r.vmax - r.vmin, offset, radius);
  // yerel (lx, ly) → u = umin + lx, v = vmin + ly → x = u·ux − v·uy, y = u·uy + v·ux
  const map = (p: Coord): Coord => {
    const u = r.umin + p.x, v = r.vmin + p.y;
    return { x: u * r.ux - v * r.uy, y: u * r.uy + v * r.ux };
  };
  return local.map((p) => ({
    ...map(p),
    ...(p.handleIn ? { handleIn: map(p.handleIn) } : {}),
    ...(p.handleOut ? { handleOut: map(p.handleOut) } : {}),
  }));
}

const KAPPA = 0.5522847498;

/** Dikdörtgen [-o, w+o]×[-o, h+o], köşeleri radius ile yuvarlanmış; radius 0 → 4 düz köşe. Geçersiz boyutta boş dizi. */
export function roundedRect(w: number, h: number, offset: number, radius: number): Pt[] {
  const x0 = 0 - offset, y0 = 0 - offset, x1 = w + offset, y1 = h + offset;
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return [];
  const r = Math.min(Math.max(0, radius), (x1 - x0) / 2, (y1 - y0) / 2);
  if (r <= 0) return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const k = KAPPA * r;
  const pts: Pt[] = [
    { x: x0 + r, y: y0 }, { x: x1 - r, y: y0 }, // üst kenar
    { x: x1, y: y0 + r }, { x: x1, y: y1 - r }, // sağ kenar
    { x: x1 - r, y: y1 }, { x: x0 + r, y: y1 }, // alt kenar
    { x: x0, y: y1 - r }, { x: x0, y: y0 + r }, // sol kenar
  ];
  const edge = (a: Pt, b: Pt) => {
    a.handleOut = { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 };
    b.handleIn = { x: b.x - (b.x - a.x) / 3, y: b.y - (b.y - a.y) / 3 };
  };
  const arc = (a: Pt, b: Pt, dirA: Pt, dirB: Pt) => {
    a.handleOut = { x: a.x + dirA.x * k, y: a.y + dirA.y * k };
    b.handleIn = { x: b.x + dirB.x * k, y: b.y + dirB.y * k };
  };
  edge(pts[0], pts[1]); arc(pts[1], pts[2], { x: 1, y: 0 }, { x: 0, y: -1 });
  edge(pts[2], pts[3]); arc(pts[3], pts[4], { x: 0, y: 1 }, { x: 1, y: 0 });
  edge(pts[4], pts[5]); arc(pts[5], pts[6], { x: -1, y: 0 }, { x: 0, y: 1 });
  edge(pts[6], pts[7]); arc(pts[7], pts[0], { x: 0, y: -1 }, { x: -1, y: 0 });
  return pts;
}

/** Satır sıralı, boş ile başlayan dolu/boş koşu uzunlukları; base-36, virgülle. */
export function encodeRle(m: Mask): string {
  const runs: number[] = [];
  let current = 0, length = 0;
  for (let i = 0; i < m.data.length; i++) {
    const v = m.data[i] ? 1 : 0;
    if (v === current) { length++; continue; }
    runs.push(length);
    current = v;
    length = 1;
  }
  runs.push(length);
  return runs.map((n) => n.toString(36)).join(',');
}

export function decodeRle(rle: string, width: number, height: number): Mask {
  const out = createMask(width, height);
  let i = 0, v = 0;
  for (const token of rle.split(',')) {
    const n = parseInt(token, 36);
    if (!Number.isFinite(n) || n < 0) throw new Error('Bölge maskesi (rle) bozuk.');
    if (v) out.data.fill(1, i, i + n);
    i += n;
    v ^= 1;
  }
  if (i !== width * height) throw new Error('Bölge maskesi (rle) boyutla uyuşmuyor.');
  return out;
}
