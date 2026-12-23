import { type BBox, type Mask, type Raster, createMask, labelComponents, fillHoles, dilateSquare, erodeSquare } from './raster';
import {
  type Pyramid, type Template, type Placement, type Fit, buildPyramid, clonePyramid, prepareTemplate, placedSize, gainAt, register,
  paintInto, covers, scan, ringColor, fillAround,
} from './locate';

/** diffThreshold: tasarım–arka plan farkı (0–255); minAreaRatio: PNG'siz bölge sayılacak en küçük alan / sayfa. */
export interface MatchOptions { diffThreshold: number; minAreaRatio: number; reviewBelow: number; rejectBelow: number }
export const DEFAULT_MATCH_OPTIONS: MatchOptions = { diffThreshold: 12, minAreaRatio: 0.0004, reviewBelow: 0.7, rejectBelow: 0.5 };

export interface StickerInput { file: string; raster: Raster }
/** scale: tasarım px / raster px; score: tasarım–arka plan farkının bu yerleşimle açıklanan oranı (0–1). */
export interface MatchedItem {
  file: string; x: number; y: number; scale: number; rotationDeg: number; score: number; needsReview: boolean;
  /** Çizim tasarımda değil arka planın kendisinde duruyor: yeri değişirse alttaki kopya görünür. */
  inBackground?: boolean;
}
export interface MatchResult { items: MatchedItem[]; unusedStickers: string[]; unmatchedRegions: Region[] }
export interface Region { bbox: BBox; mask: Mask }

export function findRegions(diff: Mask, minAreaRatio: number): Region[] {
  const opened = dilateSquare(erodeSquare(diff, 1), 1);
  const closed = erodeSquare(dilateSquare(opened, 4), 4);
  const { labels, areas } = labelComponents(closed);
  const w = closed.width;
  const box = areas.map(() => ({ x0: Infinity, y0: Infinity, x1: -1, y1: -1 }));
  for (let i = 0; i < labels.length; i++) {
    const k = labels[i];
    if (!k) continue;
    const x = i % w, y = (i / w) | 0, b = box[k];
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  const minArea = minAreaRatio * diff.width * diff.height;
  const regions: Region[] = [];
  for (let k = 1; k < areas.length; k++) {
    if (areas[k] < minArea) continue;
    const b = box[k];
    const bbox = { x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 };
    const crop = createMask(bbox.w, bbox.h);
    for (let y = 0; y < bbox.h; y++) for (let x = 0; x < bbox.w; x++) {
      crop.data[y * bbox.w + x] = labels[(bbox.y + y) * w + bbox.x + x] === k ? 1 : 0;
    }
    regions.push({ bbox, mask: fillHoles(crop) });
  }
  return regions.sort((p, q) => p.bbox.y - q.bbox.y || p.bbox.x - q.bbox.x);
}

/** İki piramidin taban düzeyindeki fark; şeffaflık da bir kanal sayılır (şeffaf sayfada beyaz sticker kaybolmaz). */
function differs(D: Pyramid, B: Pyramid, i: number, threshold: number): boolean {
  const a = D.levels[0].data, b = B.levels[0].data, o = i * 4;
  return Math.abs(a[o] - b[o]) > threshold || Math.abs(a[o + 1] - b[o + 1]) > threshold
    || Math.abs(a[o + 2] - b[o + 2]) > threshold || Math.abs(a[o + 3] - b[o + 3]) > threshold;
}

function diffMask(D: Pyramid, B: Pyramid, threshold: number): Mask {
  // Sıkıştırılmış ya da rengi kaymış arka planda her yer farklı görünür; eşiği yükselt.
  for (let t = threshold; ; t *= 2) {
    const m = createMask(D.width, D.height);
    let on = 0;
    for (let i = 0; i < m.data.length; i++) if (differs(D, B, i, t)) { m.data[i] = 1; on++; }
    if (on < 0.7 * m.data.length || t >= 48) return m;
  }
}

/** Farkın sınırında tasarımda da kenar var mı? Yoksa orada çizim değil, arka plandan silinmiş bir şey (imza gibi) vardır. */
function drawnInDesign(D: Pyramid, r: Region): boolean {
  const { w: W, h: H, data } = D.levels[0], m = r.mask, REACH = 3;
  const step = (a: number, b: number) => Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]), Math.abs(data[a + 2] - data[b + 2]), Math.abs(data[a + 3] - data[b + 3]));
  let border = 0, edged = 0;
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
    const i = y * m.width + x;
    if (!m.data[i] || (x > 0 && y > 0 && x < m.width - 1 && y < m.height - 1 && m.data[i - 1] && m.data[i + 1] && m.data[i - m.width] && m.data[i + m.width])) continue;
    border++;
    const X = x + r.bbox.x, Y = y + r.bbox.y;
    let hit = false;
    for (let yy = Math.max(0, Y - REACH); yy <= Math.min(H - 2, Y + REACH) && !hit; yy++) for (let xx = Math.max(0, X - REACH); xx <= Math.min(W - 2, X + REACH); xx++) {
      const o = (yy * W + xx) * 4;
      if (step(o, o + 4) > 8 || step(o, o + W * 4) > 8) { hit = true; break; }
    }
    if (hit) edged++;
  }
  return edged >= 0.3 * border;
}

const ANGLE_STEP = 5;
const ANGLES = Array.from({ length: 360 / ANGLE_STEP }, (_, i) => (i * ANGLE_STEP * Math.PI) / 180);
/** Bundan emin eşleşme beklemeden yerleştirilir ve sonraki aramalarda zemin sayılır. */
const CONFIDENT = 0.7;
/** Küçük sticker'lar da bulunabilsin diye arama, bölge bildirme sınırından daha küçük adalara bakar. */
const SEARCH_AREA = 0.0001;

interface Sized extends Template { boxes: { x0: number; y0: number; x1: number; y1: number }[][] }
interface Hit extends Fit { t: Sized }

/** Her parçanın her açıdaki sınır kutusu (görsel merkezine göre, ölçek 1). */
function withBoxes(t: Template): Sized {
  const hw = t.pyramid.width / 2, hh = t.pyramid.height / 2;
  return { ...t, boxes: t.parts.map((p) => ANGLES.map((a) => {
    const c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < p.xs.length; i++) {
      const dx = p.xs[i] - hw, dy = p.ys[i] - hh, x = c * dx - s * dy, y = s * dx + c * dy;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return { x0, y0, x1, y1 };
  })) };
}

const turn = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Simetrik çizimde birçok açı aynı sonucu verir; o zaman en az dönmüş olanı seç. */
const preference = (h: { pl: Placement; gain: number }) => h.gain - (0.01 * Math.abs(turn(h.pl.angle))) / Math.PI;

const bestOf = (hits: Hit[]) => hits.reduce<Hit | null>((a, b) => (!a || preference(b) > preference(a) ? b : a), null);

/** Adayları kabaca oturtur, en iyi birkaçını inceltir. */
function polish(D: Pyramid, B: Pyramid, starts: { t: Sized; pl: Placement }[]): Hit | null {
  const rough = starts.map(({ t, pl }) => ({ t, ...register(D, B, t, pl, [40], [70]) })).sort((a, b) => preference(b) - preference(a));
  const fine = (h: Hit): Hit => ({ t: h.t, ...register(D, B, h.t, h.pl, [80, 192], [45, 30]) });
  const [first, ...rest] = rough.filter((h) => h.gain > 0.2);
  if (!first) return null;
  const best = fine(first);
  // Kaba puanı yakın olanlar (aynı çizimin çeşitlemeleri gibi) arasında kararı ince ölçüm verir.
  return bestOf([best, ...rest.slice(0, 3).filter((h) => best.gain < 0.85 || h.gain > first.gain - 0.12).map(fine)]);
}

interface Start { t: Sized; pl: Placement; gain: number }

/** Aynı sticker'ın adaylarından birbirinden belirgin farklı (açı ya da yer) en iyi `n` tanesi. */
function distinct(D: Pyramid, B: Pyramid, own: Start[], n: number): Start[] {
  own.sort((a, b) => preference(b) - preference(a));
  // Kaba ölçümde açılar birbirine yakın çıkar; umut verenleri daha ince ölç.
  if (own.length > n && own[0].gain > 0.35) {
    own = own.slice(0, 40).map((c) => ({ ...c, gain: gainAt(D, B, c.t, c.pl, 72) })).sort((a, b) => preference(b) - preference(a));
  }
  const kept: Start[] = [];
  for (const c of own) {
    if (kept.length === n) break;
    const near = 0.2 * placedSize(c.t, c.pl);
    if (kept.every((k) => Math.abs(turn(k.pl.angle - c.pl.angle)) > 0.2 || Math.hypot(k.pl.cx - c.pl.cx, k.pl.cy - c.pl.cy) > near)) kept.push(c);
  }
  return kept;
}

/** Kaba taramada konum yaklaşık doğrudur ama açı yanıltıcıdır (yıldız, kar tanesi): bütün açıları tam ölçümle dene. */
function sweep(D: Pyramid, B: Pyramid, t: Sized, at: Placement): Start[] {
  const own: Start[] = [];
  for (const k of [0.93, 1, 1.075]) for (const angle of ANGLES) {
    const pl = { ...at, s: at.s * k, angle };
    own.push({ t, pl, gain: gainAt(D, B, t, pl, 28) });
  }
  return distinct(D, B, own, 3);
}

/** Ada tek bir sticker'ın (ya da onun büyük bir parçasının) sınır kutusuna uyuyorsa yerleşim adayları. */
function byShape(D: Pyramid, B: Pyramid, region: Region, area: number, templates: Sized[]): Hit | null {
  const { bbox } = region, slack = 0.1 + 4 / Math.min(bbox.w, bbox.h), found: Start[] = [];
  for (const t of templates) {
    const own: Start[] = [];
    for (const [p, part] of t.parts.entries()) for (const [i, angle] of ANGLES.entries()) {
      const b = t.boxes[p][i], sx = bbox.w / (b.x1 - b.x0), sy = bbox.h / (b.y1 - b.y0), s = Math.sqrt(sx * sy);
      if (Math.abs(sx / sy - 1) > slack) continue;
      const ratio = (part.area * s * s) / area;
      if (ratio < 0.55 || ratio > 1.6) continue;
      const pl = { s, angle, cx: bbox.x + bbox.w / 2 - (s * (b.x0 + b.x1)) / 2, cy: bbox.y + bbox.h / 2 - (s * (b.y0 + b.y1)) / 2 };
      own.push({ t, pl, gain: gainAt(D, B, t, pl, 28) });
    }
    found.push(...distinct(D, B, own, 3));
  }
  found.sort((a, b) => preference(b) - preference(a));
  return polish(D, B, found.slice(0, 8));
}

function scaleSteps(from: number, to: number, step: number): number[] {
  const n = Math.max(1, Math.ceil(Math.log(to / from) / Math.log(step)));
  return Array.from({ length: n + 1 }, (_, i) => from * (to / from) ** (i / n));
}

/** Birbirine değen sticker'lar tek ada olur: adanın içinde her sticker'ı kaba taramayla ara. */
function byScan(D: Pyramid, B: Pyramid, region: Region, t: Sized): Hit | null {
  const { bbox } = region, long = Math.max(t.box.x1 - t.box.x0, t.box.y1 - t.box.y0), size = Math.max(bbox.w, bbox.h);
  const area = { x0: bbox.x, y0: bbox.y, x1: bbox.x + bbox.w, y1: bbox.y + bbox.h };
  const spots = scan(D, t, area, scaleSteps((0.25 * size) / long, (1.05 * size) / long, 1.15), 15);
  return polish(D, B, spots.flatMap((pl) => sweep(D, B, t, pl)).sort((a, b) => preference(b) - preference(a)).slice(0, 8));
}

export interface MatchProgress { phase: 'regions' | 'match'; done: number; total: number }

/** Adım adım ilerleyen eşleştirme; her aramadan sonra ilerleme verir (iptal için). */
export function* matchStickersSteps(
  design: Raster, background: Raster, stickers: StickerInput[], options: Partial<MatchOptions> = {},
): Generator<MatchProgress, MatchResult> {
  if (design.width !== background.width || design.height !== background.height) {
    throw new Error('Tam tasarım ve arka plan aynı boyutta olmalı.');
  }
  const o = { ...DEFAULT_MATCH_OPTIONS, ...options };
  const D = buildPyramid(design), clean = buildPyramid(background), B = clonePyramid(clean);
  const diff = diffMask(D, B, o.diffThreshold), W = design.width, H = design.height;
  const islands = (minAreaRatio: number) => findRegions(diff, minAreaRatio).filter((r) => drawnInDesign(D, r));
  let regions = islands(SEARCH_AREA);
  yield { phase: 'regions', done: 0, total: regions.length };
  const templates: Sized[] = [];
  for (const s of stickers) {
    const t = prepareTemplate(s.file, s.raster);
    if (t) templates.push(withBoxes(t));
    yield { phase: 'regions', done: 0, total: regions.length };
  }
  const placed: (Hit & { inBackground?: boolean })[] = [];

  /** Yerleşimi zemine işler ve açıkladığı farkı siler; üstünde duran başka bir çizim varsa farkı kalır. */
  const accept = (hit: Hit) => {
    placed.push(hit);
    const b = paintInto(B, hit.t, hit.pl), pad = 3;
    const x0 = Math.max(0, b.x0 - pad), y0 = Math.max(0, b.y0 - pad), x1 = Math.min(W, b.x1 + pad), y1 = Math.min(H, b.y1 + pad);
    const inside = createMask(x1 - x0, y1 - y0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (covers(hit.t, hit.pl, x + 0.5, y + 0.5)) inside.data[(y - y0) * inside.width + x - x0] = 1;
    const wide = dilateSquare(inside, pad), core = erodeSquare(inside, pad);
    for (let i = 0; i < wide.data.length; i++) {
      const p = (((i / inside.width) | 0) + y0) * W + (i % inside.width) + x0;
      if (wide.data[i] && !(core.data[i] && differs(D, B, p, 64))) diff.data[p] = 0;
    }
  };
  const areaOf = (r: Region) => {
    let n = 0;
    for (let y = 0; y < r.bbox.h; y++) for (let x = 0; x < r.bbox.w; x++) if (r.mask.data[y * r.bbox.w + x] && diff.data[(y + r.bbox.y) * W + x + r.bbox.x]) n++;
    return n;
  };
  const filled = (r: Region) => { let n = 0; for (const v of r.mask.data) n += v; return n; };
  const keyOf = (r: Region) => `${r.bbox.x},${r.bbox.y},${r.bbox.w},${r.bbox.h},${filled(r)}`;

  // 1. Tek başına duran adalar: sınır kutusu bir sticker'a (ya da parçasına) uyar.
  const tried = new Map<string, Hit | null>();
  const total = regions.length;
  let done = 0;
  for (let again = true; again;) {
    again = false;
    for (const region of regions) {
      const key = keyOf(region);
      if (tried.has(key) || areaOf(region) < 0.3 * filled(region)) continue; // başka parçasıyla bulunan sticker'ın kalanı
      const hit = byShape(D, B, region, filled(region), templates);
      tried.set(key, hit);
      if (hit && hit.gain >= CONFIDENT) { accept(hit); again = true; }
      yield { phase: 'match', done: Math.min(++done, total), total };
    }
    if (again) regions = islands(SEARCH_AREA);
  }
  // 2. Kalan büyük adalar: birleşik olabilir, içini tara.
  const scanned = new Set<string>();
  for (let again = true; again;) {
    again = false;
    for (const region of islands(o.minAreaRatio)) {
      const key = keyOf(region);
      if (scanned.has(key)) continue;
      scanned.add(key);
      let best: Hit | null = tried.get(key) ?? null;
      for (const t of templates) {
        best = bestOf([best, byScan(D, B, region, t)].filter((h): h is Hit => h !== null));
        yield { phase: 'match', done: total, total };
      }
      tried.set(key, best);
      if (best && best.gain >= CONFIDENT) { accept(best); again = true; break; }
    }
  }
  // 3. Emin olunmayanlar: işaretlenerek yerleştirilir.
  for (const region of islands(SEARCH_AREA)) {
    const hit = tried.get(keyOf(region));
    if (hit && hit.gain >= o.rejectBelow && areaOf(region) >= 0.3 * filled(region)) accept(hit);
  }
  // 4. Aynı boyda bir kopya arka planın kendisine çizilmiş olabilir.
  const flat = clonePyramid(clean);
  const taken = (at: Placement) => placed.some((p) => Math.hypot(p.pl.cx - at.cx, p.pl.cy - at.cy) < 0.4 * placedSize(p.t, p.pl));
  for (const t of templates) {
    const own = placed.filter((p) => p.t === t && !p.inBackground);
    if (!own.length) continue;
    const s0 = 0.8 * Math.min(...own.map((p) => p.pl.s)), s1 = 1.25 * Math.max(...own.map((p) => p.pl.s));
    for (const start of scan(clean, t, { x0: 0, y0: 0, x1: W, y1: H }, scaleSteps(s0, s1, 1.12), 15)) {
      if (taken(start)) continue;
      fillAround(flat, t, start, ringColor(clean, t, start));
      const fit = polish(D, flat, sweep(D, flat, t, start));
      if (fit && fit.gain >= CONFIDENT && fit.pl.s >= s0 && fit.pl.s <= s1 && !taken(fit.pl)) placed.push({ ...fit, inBackground: true });
    }
    yield { phase: 'match', done: total, total };
  }

  const items = placed.map(({ t, pl, gain, inBackground }): MatchedItem => ({
    file: t.file, x: pl.cx, y: pl.cy, scale: pl.s,
    rotationDeg: ((((pl.angle * 180) / Math.PI + 180) % 360) + 360) % 360 - 180,
    score: gain, needsReview: gain < o.reviewBelow, ...(inBackground ? { inBackground } : {}),
  })).sort((a, b) => a.y - b.y || a.x - b.x);
  const used = new Set(items.map((i) => i.file));
  return { items, unusedStickers: stickers.map((s) => s.file).filter((f) => !used.has(f)), unmatchedRegions: islands(o.minAreaRatio) };
}

export function matchStickers(
  design: Raster, background: Raster, stickers: StickerInput[], options: Partial<MatchOptions> = {},
): MatchResult {
  const steps = matchStickersSteps(design, background, stickers, options);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}
