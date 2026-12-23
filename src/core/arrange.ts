/**
 * Boşluk açma: kesim çizgileri birbirine ya da sayfa kenarına fazla yakınsa sticker'ları olabildiğince az kaydırır.
 * Yakın kesimler arasında kalan ince şerit kâğıttan kopar; tasarımda bu yüzden 2 mm istenir.
 */
import { type Item, type Pack, itemLabel, mmPerDesignPx } from './project';
import type { Message } from './pipeline';
import { type Coord, type Pt, flattenClosedPath, pointInPolygon, polygonBounds } from './geometry';
import { closestPoints } from './checks';

export interface ArrangeOptions {
  /** Kesimler arası en az boşluk (mm); verilmezse pack ayarı. */
  gapMm?: number;
  /** Kesimin sayfa kenarına en az uzaklığı (mm). */
  marginMm?: number;
  /** Bir sticker'ın yerinden en çok ayrılabileceği uzaklık (mm). */
  maxShiftMm?: number;
  /** Önceki aralamanın kaydırdıkları: yerinde duranların sınırı ilk yerlerinden sayılır. */
  earlier?: MovedItem[];
}
/** dx, dy tasarım pikselinde; mm kaydırma uzunluğu. */
export interface Shift { id: string; dx: number; dy: number; mm: number }
/** Kaydırma sınırına rağmen dar kalan çift; b null ise sayfa kenarı. */
export interface TightPair { a: string; b: string | null; gapMm: number }
export interface ArrangeResult { shifts: Shift[]; tight: TightPair[] }

const DEFAULTS = { marginMm: 3, maxShiftMm: 1.5 };
/** Yuvarlamadan sonra da sınırın altında kalmamak için hedefe eklenen pay (mm). */
const SLACK = 0.02;
const ROUNDS = 300;
/** Bu kadar tur kayda değer iyileşme yoksa kalan yer açılamıyordur. */
const STALLED = 40;

interface Body { id: string; path: Coord[]; box: ReturnType<typeof polygonBounds>; fixed: boolean; x: number; y: number;
  /** Önceki aralamadan kalan kayma (mm). */
  ox: number; oy: number }

const placedPath = (b: Body): Coord[] => (b.x || b.y ? b.path.map((p) => ({ x: p.x + b.x, y: p.y + b.y })) : b.path);

/** İki kesim arasındaki boşluk ve a'dan b'ye birim yön. İç içeyse boşluk negatif: merkezleri birleştiren eksende ne kadar bindikleri. */
function separation(a: Body, b: Body): { gap: number; nx: number; ny: number } {
  const pa = placedPath(a), pb = placedPath(b), c = closestPoints(pa, pb);
  if (c.distance > 1e-6 && !pointInPolygon(pa[0], pb) && !pointInPolygon(pb[0], pa)) {
    return { gap: c.distance, nx: (c.to.x - c.from.x) / c.distance, ny: (c.to.y - c.from.y) / c.distance };
  }
  const dx = (b.box.minX + b.box.maxX) / 2 + b.x - (a.box.minX + a.box.maxX) / 2 - a.x, dy = (b.box.minY + b.box.maxY) / 2 + b.y - (a.box.minY + a.box.maxY) / 2 - a.y;
  const l = Math.hypot(dx, dy), nx = l ? dx / l : 1, ny = l ? dy / l : 0;
  let front = -Infinity, back = Infinity;
  for (const p of pa) front = Math.max(front, p.x * nx + p.y * ny);
  for (const p of pb) back = Math.min(back, p.x * nx + p.y * ny);
  return { gap: Math.min(-0.01, back - front), nx, ny };
}

export function openGaps(pack: Pack, cuts: Map<string, Pt[]>, opts: ArrangeOptions = {}): ArrangeResult {
  const gap = opts.gapMm ?? pack.defaults.minGapMm, { marginMm, maxShiftMm } = { ...DEFAULTS, ...opts };
  const mm = mmPerDesignPx(pack), page = { w: pack.page.widthMm, h: pack.page.heightMm };
  const before = new Map(stillMoved(pack, opts.earlier ?? []).map(({ m }) => [m.id, m.from]));
  const bodies: Body[] = pack.items.flatMap((item: Item) => {
    const cut = cuts.get(item.id);
    if (!cut || item.printOnly) return [];
    const path = flattenClosedPath(cut, 0.5).map((p) => ({ x: p.x * mm.x, y: p.y * mm.y }));
    const from = before.get(item.id) ?? item;
    return [{ id: item.id, path, box: polygonBounds(path), fixed: item.inBackground === true, x: 0, y: 0, ox: (item.x - from.x) * mm.x, oy: (item.y - from.y) * mm.y }];
  });
  // Kaydırma sınırı içinde birbirine değebilecek çiftler
  const pairs: [Body, Body][] = [], reach = gap + 2 * maxShiftMm;
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const a = bodies[i], b = bodies[j];
    if (a.box.maxX + reach < b.box.minX || b.box.maxX + reach < a.box.minX || a.box.maxY + reach < b.box.minY || b.box.maxY + reach < a.box.minY) continue;
    pairs.push([a, b]);
  }
  const push = (b: Body, dx: number, dy: number) => {
    b.x += dx; b.y += dy;
    const x = b.ox + b.x, y = b.oy + b.y, l = Math.hypot(x, y), most = maxShiftMm - SLACK;
    if (l > most) { b.x = (x * most) / l - b.ox; b.y = (y * most) / l - b.oy; }
  };
  /** Sayfa kenarına eksik kalan pay, yatay ve dikey (+ sağa/aşağı kaydır). */
  const edges = (b: Body, want: number) => {
    const left = want - b.box.minX - b.x, right = b.box.maxX + b.x - (page.w - want), top = want - b.box.minY - b.y, bottom = b.box.maxY + b.y - (page.h - want);
    return { dx: left > 0 ? left : right > 0 ? -right : 0, dy: top > 0 ? top : bottom > 0 ? -bottom : 0, worst: Math.max(left, right, top, bottom) };
  };

  const target = gap + SLACK;
  let best = Infinity, goal = Infinity, since = 0, kept = bodies.map(() => ({ x: 0, y: 0 }));
  for (let round = 0; round <= ROUNDS && gap >= 0; round++) {
    // Önce ölç: en az açık kalan yerleşim saklanır (sınıra takılan çift yüzünden sonuç kötüleşmesin).
    let missing = 0;
    const steps: (() => void)[] = [];
    for (const [a, b] of gap > 0 ? pairs : []) {
      const s = separation(a, b), need = target - s.gap;
      if (need <= SLACK / 2) continue;
      missing += need;
      if (a.fixed && b.fixed) continue;
      const share = a.fixed || b.fixed ? 1 : 0.5;
      // İç içe girinti, eksen ölçüsünden çok daha kısa yoldan açılabilir: küçük adımlarla ilerle.
      const step = (s.gap < 0 ? Math.min(need, 0.3) : need) * share;
      steps.push(() => {
        if (!a.fixed) push(a, -s.nx * step, -s.ny * step);
        if (!b.fixed) push(b, s.nx * step, s.ny * step);
      });
    }
    for (const b of bodies) {
      const e = edges(b, marginMm + SLACK);
      if (e.worst <= SLACK / 2) continue;
      missing += e.worst;
      if (!b.fixed) steps.push(() => push(b, e.dx, e.dy));
    }
    if (missing < best - 1e-9) { best = missing; kept = bodies.map((b) => ({ x: b.x, y: b.y })); }
    if (missing < goal * 0.995) { goal = missing; since = 0; } else if (++since > STALLED) break;
    if (!steps.length) break;
    for (const step of steps) step();
  }
  bodies.forEach((b, i) => { b.x = kept[i].x; b.y = kept[i].y; });

  const shifts = bodies.flatMap((b) => {
    const mmLength = Math.hypot(b.x, b.y);
    return mmLength < 0.01 ? [] : [{ id: b.id, dx: b.x / mm.x, dy: b.y / mm.y, mm: mmLength }];
  });
  const tight: TightPair[] = [];
  if (gap > 0) for (const [a, b] of pairs) {
    const s = separation(a, b);
    if (s.gap < gap - 1e-3) tight.push({ a: a.id, b: b.id, gapMm: Math.max(0, s.gap) });
  }
  for (const b of bodies) { const e = edges(b, marginMm); if (e.worst > 1e-3) tight.push({ a: b.id, b: null, gapMm: marginMm - e.worst }); }
  return { shifts, tight };
}

/** Kaydırmaları pack'e uygular (yerinde değiştirir). */
function applyShifts(pack: Pack, shifts: Shift[]): void {
  const round = (v: number) => Math.round(v * 100) / 100;
  for (const s of shifts) {
    const item = pack.items.find((i) => i.id === s.id);
    if (item) { item.x = round(item.x + s.dx); item.y = round(item.y + s.dy); }
  }
}

/** Mesajda taşınan yeni yerler; öğe sonradan oynatılır ya da geri alınırsa mesajdan düşer. `from` ilk yeri, `mm` ona uzaklığı. */
export interface MovedItem { id: string; x: number; y: number; mm: number; from: Coord }

/** Kaydırıldığı yerde duran öğeler. */
const stillMoved = (pack: Pack, moved: MovedItem[]): { m: MovedItem; item: Item }[] =>
  moved.flatMap((m) => { const item = pack.items.find((i) => i.id === m.id); return item && item.x === m.x && item.y === m.y ? [{ m, item }] : []; });

/** "2 sticker … kaydırıldı: a (0.5 mm), b (0.5 mm)"; kaydırılan yerinde duran kalmadıysa null. */
export function arrangedText(pack: Pack, moved: MovedItem[]): string | null {
  const still = stillMoved(pack, moved);
  if (!still.length) return null;
  const tenths = (m: MovedItem) => Math.round(m.mm * 10);
  const list = still.sort((a, b) => tenths(b.m) - tenths(a.m)).map(({ m, item }) => `${itemLabel(item).replace(/\.png$/i, '')} (${m.mm.toFixed(1)} mm)`).join(', ');
  return `${still.length} sticker, kesimler arasında boşluk kalsın diye kaydırıldı: ${list}.`;
}

/** Boşlukları açar, pack'i yerinde günceller; gerek yoksa null. */
export function arrangePack(pack: Pack, cuts: Map<string, Pt[]>, opts: ArrangeOptions = {}): { shifts: Shift[]; tight: TightPair[]; message: Message } | null {
  const { shifts, tight } = openGaps(pack, cuts, opts);
  if (!shifts.length) return null;
  const from = new Map(stillMoved(pack, opts.earlier ?? []).map(({ m }) => [m.id, m.from]));
  for (const s of shifts) if (!from.has(s.id)) { const i = pack.items.find((q) => q.id === s.id)!; from.set(s.id, { x: i.x, y: i.y }); }
  applyShifts(pack, shifts);
  const mm = mmPerDesignPx(pack);
  const moved = [...from].map(([id, f]): MovedItem => { const i = pack.items.find((q) => q.id === id)!; return { id, x: i.x, y: i.y, from: f, mm: Math.hypot((i.x - f.x) * mm.x, (i.y - f.y) * mm.y) }; });
  return { shifts, tight, message: { level: 'info', code: 'ARRANGED', moved, text: arrangedText(pack, moved)! } };
}
