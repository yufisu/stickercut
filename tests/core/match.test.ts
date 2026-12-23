import { describe, it, expect } from 'vitest';
import { matchStickers } from '../../src/core/match';
import { createRaster, cloneRaster } from '../../src/core/render';
import { itemMatrix } from '../../src/core/geometry';
import type { Raster } from '../../src/core/raster';
import type { MatchedItem } from '../../src/core/match';
import { makeScene, paint, PLACEMENTS, type ScenePlacement } from '../helpers/scene';
import { drawSmooth } from '../helpers/draw';

/** Beklenen her yerleşim tam bir kez bulunmuş olmalı (konum px, ölçek oran, açı derece toleransı). */
function expectPlacements(items: MatchedItem[], expected: ScenePlacement[], tol = { px: 1, scale: 0.01, deg: 0.7 }): void {
  expect(items.map((i) => `${i.file} ${Math.round(i.x)},${Math.round(i.y)}`)).toHaveLength(expected.length);
  for (const p of expected) {
    const hit = items.filter((i) => i.file === p.file && Math.hypot(i.x - p.x, i.y - p.y) <= tol.px);
    expect(hit, `${p.file} @ ${p.x},${p.y}`).toHaveLength(1);
    expect(Math.abs(hit[0].scale / p.scale - 1)).toBeLessThan(tol.scale);
    expect(Math.abs(hit[0].rotationDeg - (p.rotationDeg ?? 0))).toBeLessThan(tol.deg);
  }
}

/** Kendi sticker'larıyla sahne: gerçek dışa aktarma gibi alan ortalamalı (yumuşak kenarlı) çizim. */
function scene(stickers: Record<string, Raster>, placements: ScenePlacement[], bg = paint(700, 900, () => [226, 236, 246, 255]), inBackground: ScenePlacement[] = []) {
  const draw = (r: Raster, p: ScenePlacement) => {
    const s = stickers[p.file];
    drawSmooth(r, s, itemMatrix({ ...p, rotationDeg: p.rotationDeg ?? 0 }, s.width, s.height));
  };
  const background = cloneRaster(bg);
  for (const p of inBackground) draw(background, p);
  const design = cloneRaster(background);
  for (const p of placements) draw(design, p);
  return { design, background, stickers: Object.entries(stickers).map(([file, raster]) => ({ file, raster })) };
}
const disc = (x: number, y: number, cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
const star = (cx: number, cy: number, r: number, n = 5) => (x: number, y: number) => {
  const a = Math.atan2(y - cy, x - cx), d = Math.hypot(x - cx, y - cy);
  return d < r * (0.68 + 0.32 * Math.cos(n * a));
};

describe('matchStickers', () => {
  it('tüm kopyaları doğru sticker, konum (±1px) ve ölçekle (±%1) bulur', () => {
    const { design, background, stickers } = makeScene();
    const res = matchStickers(design, background, stickers);
    expect(res.items).toHaveLength(PLACEMENTS.length);
    expect(res.unmatchedRegions).toEqual([]);
    for (const p of PLACEMENTS) {
      const hit = res.items.find((i) => Math.hypot(i.x - p.x, i.y - p.y) < 3);
      expect(hit, `${p.file} @ ${p.x},${p.y}`).toBeDefined();
      expect(hit!.file).toBe(p.file);
      expect(Math.abs(hit!.x - p.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(hit!.y - p.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(hit!.scale / p.scale - 1)).toBeLessThan(0.01);
      expect(hit!.needsReview).toBe(false);
    }
    expect(res.unusedStickers).toEqual(['kullanilmayan.png']);
  });

  it('birbirine değen iki sticker’ı ayrı ayrı bulur', () => {
    const placements = [{ file: 'cay.png', x: 300, y: 300, scale: 0.5 }, { file: 'kahve.png', x: 478, y: 300, scale: 0.5 }];
    const { design, background, stickers } = makeScene(placements);
    const res = matchStickers(design, background, stickers);
    expectPlacements(res.items, placements);
    expect(res.unmatchedRegions).toEqual([]);
  });

  it('aynı PNG’nin farklı açılardaki iki kopyasını ayrı ayrı bulur', () => {
    const placements = [
      { file: 'kullanilmayan.png', x: 230, y: 300, scale: 0.6, rotationDeg: 20 },
      { file: 'kullanilmayan.png', x: 590, y: 880, scale: 0.5, rotationDeg: -15 },
    ];
    const { design, background, stickers } = makeScene(placements);
    const res = matchStickers(design, background, stickers);
    expect(res.items).toHaveLength(2);
    expect(res.unmatchedRegions).toEqual([]);
    for (const expected of placements) {
      const item = res.items.find((i) => Math.hypot(i.x - expected.x, i.y - expected.y) < 5);
      expect(item?.file).toBe(expected.file);
      expect(item!.rotationDeg).toBeCloseTo(expected.rotationDeg, 0);
      expect(item!.scale).toBeCloseTo(expected.scale, 2);
    }
  });

  it('tasarımdaki şeffaf alanlar (RGB çöp) sahte bölge üretmez', () => {
    const { background, stickers } = makeScene([]);
    const design = cloneRaster(background);
    const bg = cloneRaster(background);
    for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) {
      const o = (y * design.width + x) * 4;
      design.data.set([(x * 37) % 256, (y * 91) % 256, 17, 0], o);
      bg.data.set([0, 0, 0, 0], o);
    }
    const res = matchStickers(design, bg, stickers);
    expect(res.items).toEqual([]);
    expect(res.unmatchedRegions).toEqual([]);
  });

  it('farklı boyutlu tasarım ve arka planı reddeder', () => {
    const { design, stickers } = makeScene([]);
    expect(() => matchStickers(design, createRaster(10, 10), stickers)).toThrow('aynı boyutta');
  });

  it('zemine yakın renkli çizimi parçalamadan tek sticker olarak bulur', () => {
    // Gövde zeminden yalnızca ~20 ton koyu; çizgileri belirgin.
    const pot = paint(500, 400, (x, y) => {
      if (!disc(x, y, 230, 210, 150) && !disc(x, y, 390, 180, 70)) return null;
      if (disc(x, y, 390, 180, 36)) return null;
      return (x + 2 * y) % 90 < 10 ? [120, 140, 190, 255] : [206, 216, 228, 255];
    });
    const placements = [{ file: 'pot.png', x: 330.4, y: 420.7, scale: 0.52, rotationDeg: -7.3 }];
    const s = scene({ 'pot.png': pot }, placements);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, placements);
    expect(res.items[0].needsReview).toBe(false);
    expect(res.unmatchedRegions).toEqual([]);
  });

  it('ayrı parçalardan oluşan sticker’ı (yazı) tek öğe sayar', () => {
    const words = paint(600, 400, (x, y) => {
      if (x > 40 && x < 300 && y > 40 && y < 110) return (x >> 4) & 1 ? [40, 70, 160, 255] : [90, 130, 220, 255];
      if (x > 180 && x < 560 && y > 160 && y < 240) return (x >> 5) & 1 ? [40, 70, 160, 255] : [90, 130, 220, 255];
      if (x > 80 && x < 240 && y > 290 && y < 360) return [60, 90, 190, 255];
      return null;
    });
    const placements = [{ file: 'yazi.png', x: 350.3, y: 300.6, scale: 0.7, rotationDeg: 4 }];
    const s = scene({ 'yazi.png': words }, placements);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, placements);
    expect(res.unmatchedRegions).toEqual([]);
  });

  it('minik sticker’ı da bulur', () => {
    const inside = star(200, 200, 180);
    const tiny = paint(400, 400, (x, y) => (inside(x, y) ? (disc(x, y, 240, 180, 70) ? [90, 60, 170, 255] : [240, 190, 40, 255]) : null));
    const placements = [{ file: 'yildiz.png', x: 512.4, y: 240.2, scale: 0.05, rotationDeg: 12 }];
    const s = scene({ 'yildiz.png': tiny }, placements);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, placements, { px: 0.5, scale: 0.04, deg: 3 });
  });

  it('PNG’si olmayan çizimin yerine benzer silüetli başka sticker koymaz', () => {
    const card = (r: number, g: number, b: number) => paint(300, 400, (x, y) =>
      (disc(x, y, 150, 200, 90) ? [255 - r, 255 - g, 255 - b, 255] : [r, g, b, 255]));
    const all = { 'a.png': card(180, 40, 40), 'b.png': card(30, 30, 60) };
    const s = scene(all, [{ file: 'a.png', x: 180, y: 200, scale: 0.6 }, { file: 'b.png', x: 480, y: 200, scale: 0.6 }]);
    const res = matchStickers(s.design, s.background, s.stickers.filter((x) => x.file === 'a.png'));
    expect(res.items.map((i) => Math.round(i.x))).toEqual([180]);
    expect(res.unmatchedRegions).toHaveLength(1);
  });

  it('konumu, ölçeği ve açıyı piksel altı doğrulukla bulur', () => {
    const blob = paint(900, 700, (x, y) => (disc(x, y, 420, 350, 300) || disc(x, y, 700, 300, 130)
      ? [120 + 90 * Math.sin(x / 40), 110 + 80 * Math.cos(y / 33), 90, 255] : null));
    const placements = [
      { file: 'k.png', x: 251.37, y: 260.81, scale: 0.3127, rotationDeg: 3.4 },
      { file: 'k.png', x: 471.62, y: 640.18, scale: 0.4031, rotationDeg: -151.2 },
    ];
    const s = scene({ 'k.png': blob }, placements);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, placements, { px: 0.15, scale: 0.001, deg: 0.1 });
  });

  it('arka plana çizilmiş kopyayı bulup işaretler', () => {
    const inside = star(200, 200, 185, 6);
    const flake = paint(400, 400, (x, y) => (inside(x, y)
      ? disc(x, y, 320, 200, 34) ? [60, 60, 130, 255] : (Math.hypot(x - 200, y - 200) / 45) & 1 ? [70, 120, 210, 255] : [170, 205, 250, 255] : null));
    const placed = { file: 'kar.png', x: 180, y: 200, scale: 0.3 }, drawn = { file: 'kar.png', x: 520.5, y: 640.3, scale: 0.32, rotationDeg: 9 };
    const s = scene({ 'kar.png': flake }, [placed], undefined, [drawn]);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, [placed, drawn]);
    expect(res.items.filter((i) => i.inBackground).map((i) => Math.round(i.y))).toEqual([640]);
  });

  it('yalnızca arka planda bulunan yazıyı (tasarımda silinmiş) sticker saymaz', () => {
    const dot = paint(300, 300, (x, y) => (disc(x, y, 150, 150, 140) ? (y > 150 ? [230, 120, 40, 255] : [40, 60, 120, 255]) : null));
    const placements = [{ file: 'nokta.png', x: 200, y: 200, scale: 0.6 }];
    const s = scene({ 'nokta.png': dot }, placements);
    for (let y = 600; y < 640; y++) for (let x = 200; x < 420; x++) if ((x >> 3) % 3) s.background.data.set([40, 60, 120, 255], (y * 700 + x) * 4);
    const res = matchStickers(s.design, s.background, s.stickers);
    expectPlacements(res.items, placements);
    expect(res.unmatchedRegions).toEqual([]);
  });
});
