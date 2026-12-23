import { describe, it, expect } from 'vitest';
import { openGaps, arrangePack, arrangedText } from '../../src/core/arrange';
import { closestPoints, polylineDistance } from '../../src/core/checks';
import { DEFAULT_SETTINGS, type Item, type Pack } from '../../src/core/project';
import type { Pt } from '../../src/core/geometry';

/** 10 px = 1 mm; sayfa 80 × 120 mm. */
const item = (id: string, x: number, y: number, extra: Partial<Item> = {}): Item => ({
  id, file: `${id}.png`, x, y, scale: 1, rotationDeg: 0, printOnly: false, needsReview: false, matchScore: 1, overrides: {}, ...extra,
});
const packOf = (items: Item[]): Pack => ({
  version: 4, page: { widthMm: 80, heightMm: 120 }, designSize: { widthPx: 800, heightPx: 1200 },
  files: { design: 't.png', background: 'a.png' }, defaults: { ...DEFAULT_SETTINGS }, items,
});
const circle = (i: Item, r: number): Pt[] => Array.from({ length: 48 }, (_, k) => ({ x: i.x + r * Math.cos((k * Math.PI) / 24), y: i.y + r * Math.sin((k * Math.PI) / 24) }));
const cutsOf = (items: Item[], r = 50) => new Map(items.map((i) => [i.id, circle(i, r)]));
const moved = (items: Item[], res: ReturnType<typeof openGaps>) => items.map((i) => { const s = res.shifts.find((q) => q.id === i.id); return { ...i, x: i.x + (s?.dx ?? 0), y: i.y + (s?.dy ?? 0) }; });
const gapsMm = (items: Item[], r = 50) => { const c = [...cutsOf(items, r).values()], out: number[] = []; for (let i = 0; i < c.length; i++) for (let j = 0; j < i; j++) out.push(polylineDistance(c[i], c[j]) / 10); return out; };

describe('closestPoints', () => {
  it('uzaklığı ve en yakın noktaları verir', () => {
    const sq = (x: number): Pt[] => [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }];
    const c = closestPoints(sq(0), sq(25));
    expect(c.distance).toBeCloseTo(15, 6);
    expect(c.from.x).toBeCloseTo(10, 6);
    expect(c.to.x).toBeCloseTo(25, 6);
  });
});

describe('openGaps', () => {
  it('boşluk yeterliyse hiçbir şeye dokunmaz', () => {
    const items = [item('a', 200, 300), item('b', 330, 300)];
    expect(openGaps(packOf(items), cutsOf(items))).toEqual({ shifts: [], tight: [] });
  });

  it('yakın iki sticker\'ı eşit paylaşarak tam 2 mm\'ye açar, gereğinden fazla kaydırmaz', () => {
    const items = [item('a', 200, 300), item('b', 310, 300)]; // 1 mm
    const res = openGaps(packOf(items), cutsOf(items));
    const gap = gapsMm(moved(items, res))[0];
    expect(gap).toBeGreaterThanOrEqual(2);
    expect(gap).toBeLessThan(2.1);
    expect(res.shifts).toHaveLength(2);
    for (const s of res.shifts) expect(s.mm).toBeLessThan(0.6);
    expect(res.tight).toEqual([]);
  });

  it('arka plana çizili ve kilitli öğeyi oynatmaz; payı komşusu üstlenir', () => {
    const items = [item('a', 200, 300, { inBackground: true }), item('b', 310, 300)];
    const res = openGaps(packOf(items), cutsOf(items));
    expect(res.shifts.map((s) => s.id)).toEqual(['b']);
    expect(gapsMm(moved(items, res))[0]).toBeGreaterThanOrEqual(2);
  });

  it('sıkışık üçlüde zinciri de çözer', () => {
    const items = [item('a', 200, 300), item('b', 310, 300), item('c', 420, 300)];
    const res = openGaps(packOf(items), cutsOf(items));
    expect(Math.min(...gapsMm(moved(items, res)))).toBeGreaterThanOrEqual(2);
    expect(Math.max(...res.shifts.map((s) => s.mm))).toBeLessThanOrEqual(1.5);
  });

  it('sayfa kenarına 3 mm\'den yakın kesimi içeri alır', () => {
    const items = [item('a', 70, 300)]; // sol kenara 2 mm
    const res = openGaps(packOf(items), cutsOf(items));
    expect(moved(items, res)[0].x).toBeGreaterThanOrEqual(80);
    expect(moved(items, res)[0].x).toBeLessThan(81);
  });

  it('1.5 mm sınırını aşmaz; çözülemeyeni bildirir ama açabildiği kadar açar', () => {
    const items = [item('a', 200, 300), item('b', 270, 300)]; // 3 mm iç içe
    const res = openGaps(packOf(items), cutsOf(items));
    for (const s of res.shifts) expect(s.mm).toBeLessThanOrEqual(1.5);
    expect(res.tight).toHaveLength(1);
    expect(res.tight[0]).toMatchObject({ a: 'a', b: 'b' });
    const after = moved(items, res);
    expect(after[1].x - after[0].x).toBeGreaterThan(90);
  });

  it('arrangePack yerleri günceller ve kimin ne kadar kaydığını yazar; geri alınınca mesaj boşalır', () => {
    const pack = packOf([item('a', 200, 300), item('b', 310, 300), item('c', 600, 900)]);
    const res = arrangePack(pack, cutsOf(pack.items))!;
    expect(pack.items[0].x).toBeLessThan(200);
    expect(pack.items[2]).toMatchObject({ x: 600, y: 900 });
    expect(res.message).toMatchObject({ level: 'info', code: 'ARRANGED' });
    expect(res.message.text).toMatch(/2 sticker.*a \(0\.5 mm\), b \(0\.5 mm\)/);
    expect(arrangedText(pack, res.message.moved!)).toBe(res.message.text);
    Object.assign(pack.items[0], { x: 200, y: 300 }); Object.assign(pack.items[1], { x: 310, y: 300 });
    expect(pack.items[0]).toMatchObject({ x: 200, y: 300 });
    expect(arrangedText(pack, res.message.moved!)).toBeNull();
    expect(arrangePack(packOf([item('a', 200, 300)]), cutsOf([item('a', 200, 300)]))).toBeNull();
  });

  it('yeniden çalışınca sınır ilk yerden sayılır, mesaj toplam kaymayı yazar', () => {
    const stuck = packOf([item('a', 200, 300), item('b', 270, 300)]); // 3 mm iç içe, açılamaz
    let earlier = arrangePack(stuck, cutsOf(stuck.items))!.message.moved;
    for (let k = 0; k < 3; k++) earlier = arrangePack(stuck, cutsOf(stuck.items), { earlier })?.message.moved ?? earlier;
    expect(Math.hypot(stuck.items[0].x - 200, stuck.items[0].y - 300)).toBeLessThanOrEqual(15);
    expect(Math.hypot(stuck.items[1].x - 270, stuck.items[1].y - 300)).toBeLessThanOrEqual(15);

    const pack = packOf([item('a', 200, 300), item('b', 310, 300), item('c', 560, 300), item('d', 670, 300)]);
    const first = arrangePack(pack, cutsOf(pack.items))!;
    Object.assign(pack.items[3], { x: 700 }); // c–d arasını kullanıcı açtı
    pack.defaults.minGapMm = 3;
    const second = arrangePack(pack, cutsOf(pack.items), { earlier: first.message.moved })!;
    expect(second.message.text).toMatch(/3 sticker.*a \(1\.0 mm\), b \(1\.0 mm\), c \(0\.5 mm\)/);
  });

  it('yalnızca baskı öğelerini (kesimi yok) yok sayar', () => {
    const items = [item('a', 200, 300), item('b', 210, 300, { printOnly: true })];
    expect(openGaps(packOf(items), cutsOf([items[0]])).shifts).toEqual([]);
  });
});
