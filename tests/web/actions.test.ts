import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../web/src/engine/engine', () => {
  const engine = {
    onRespawn: null as (() => void) | null,
    addFiles: vi.fn().mockImplementation(async (files: { name: string }[]) => files.map((f) => ({ name: f.name, width: 100, height: 100 }))),
    removeFiles: vi.fn().mockResolvedValue(null),
    roles: vi.fn().mockResolvedValue({ design: 'design.png', background: 'background.png', stickers: ['sticker.png'], ambiguous: false }),
    reset: vi.fn().mockResolvedValue(null),
    cuts: vi.fn().mockResolvedValue({ messages: [] }),
    init: vi.fn(),
  };
  class JobCancelledError extends Error {}
  return { engine, JobCancelledError };
});
vi.mock('../../web/src/platform/storage', () => ({
  saveFiles: vi.fn().mockResolvedValue(undefined),
  saveDoc: vi.fn().mockResolvedValue(undefined),
  clear: vi.fn().mockResolvedValue(undefined),
  load: vi.fn().mockResolvedValue({ files: undefined, doc: undefined }),
  savePrefs: vi.fn(),
}));

vi.mock('../../web/src/platform/pdf-raster', () => ({ rasterizePdf: vi.fn() }));

import { engine } from '../../web/src/engine/engine';
import { rasterizePdf } from '../../web/src/platform/pdf-raster';
import * as storage from '../../web/src/platform/storage';
import { store, busy } from '../../web/src/app/store';
import { addFiles, addNewSticker, removeFile, setRole, newProject, restore } from '../../web/src/app/actions/files';
import { place } from '../../web/src/app/actions/placement';
import { arrangeNow } from '../../web/src/app/actions/arrange';
import { duplicateSelected, setPlacement, undo } from '../../web/src/app/actions/edit';
import { cutKey } from '../../web/src/app/cut-key';
import { DEFAULT_SETTINGS, type Pack } from '../../src/core/project';
import { flushSaves } from '../../web/src/app/actions/autosave';
import type { FileEntry, Role } from '../../web/src/app/store';
import { pngHeader, withDpi } from '../helpers/png-dpi';

const bitmap = () => ({ width: 100, height: 100, close: vi.fn() }) as unknown as ImageBitmap;
function entry(name: string, role: Role): FileEntry {
  return { name, role, width: 100, height: 100, bytes: new Uint8Array([1]), bitmap: bitmap(), thumb: bitmap() };
}
const file = (name: string) => ({ name, type: name.endsWith('.png') ? 'image/png' : 'text/plain', arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as unknown as File);

const pngFile = (name: string, bytes: Uint8Array) => ({ name, type: 'image/png', arrayBuffer: async () => bytes.slice().buffer } as unknown as File);
const a100x140 = withDpi(pngHeader(1378, 1929), 350);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('createImageBitmap', vi.fn().mockImplementation(async () => bitmap()));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, clear: () => undefined });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { fn(); return 1; });
  vi.stubGlobal('window', globalThis);
  store.files.value = new Map([
    ['design.png', entry('design.png', 'design')],
    ['background.png', entry('background.png', 'background')],
    ['sticker.png', entry('sticker.png', 'sticker')],
  ]);
  store.doc.value = null;
  store.jobs.value = new Map();
  store.notice.value = null;
  store.rolesLocked.value = false;
  store.pageSetup.value = { widthMm: 80, heightMm: null };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('dosya aksiyonları', () => {
  it('addFiles PNG’leri motora ekler, rolleri otomatik atar ve dosya kaydını yazar', async () => {
    store.files.value = new Map();
    await addFiles([file('design.png'), file('background.png'), file('sticker.png'), file('not.txt')]);
    expect(engine.addFiles).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ name: 'design.png' })]), expect.anything());
    expect([...store.files.value.values()].map((f) => f.role)).toEqual(['design', 'background', 'sticker']);
    expect(storage.saveFiles).toHaveBeenCalled();
    expect(busy.value).toBe(false);
  });

  it('kullanıcı rolü elle değiştirdiyse yeni dosyalar mevcut rolleri bozmaz', async () => {
    setRole('sticker.png', 'design');
    expect(store.files.value.get('design.png')!.role).toBe('ignore'); // tek tam tasarım olabilir
    expect(store.rolesLocked.value).toBe(true);
    vi.mocked(engine.roles).mockResolvedValueOnce({ design: 'design.png', background: 'background.png', stickers: ['sticker.png', 'yeni.png'], ambiguous: false });
    await addFiles([file('yeni.png')]);
    expect(store.files.value.get('sticker.png')!.role).toBe('design');
    expect(store.files.value.get('yeni.png')!.role).toBe('sticker');
  });

  it('removeFile belge yokken dosyayı motor ve mağazadan siler, bitmap’leri kapatır', async () => {
    const f = store.files.value.get('sticker.png')!;
    await removeFile('sticker.png');
    expect(engine.removeFiles).toHaveBeenCalledWith(['sticker.png']);
    expect(store.files.value.has('sticker.png')).toBe(false);
    expect(f.bitmap.close).toHaveBeenCalled();
  });

  it('place: tam tasarım yoksa uyarır, varsa motoru çağırıp belgeyi açar', async () => {
    store.files.value.get('design.png')!.role = 'ignore';
    expect(await place()).toBe(false);
    expect(engine.init).not.toHaveBeenCalled();
    store.files.value.get('design.png')!.role = 'design';
    const pack = {
      version: 4, page: { widthMm: 80, heightMm: 80 }, designSize: { widthPx: 100, heightPx: 100 },
      files: { design: 'design.png', background: 'background.png' }, defaults: {} as never,
      items: [{ id: 'i1', file: 'sticker.png', x: 50, y: 50, scale: 0.5, rotationDeg: 0, printOnly: false, needsReview: false, matchScore: 0.9, overrides: {} }],
    };
    vi.mocked(engine.init).mockResolvedValue({ pack, roles: { design: 'design.png', background: 'background.png', stickers: [], ambiguous: false }, unmatchedRegions: [], messages: [] } as never);
    expect(await place()).toBe(true);
    expect(store.doc.value?.items).toHaveLength(1);
    expect(engine.cuts).toHaveBeenCalled();
  });

  it('place: arka plan yoksa tek sayfa modunda çalışır ve üretilen arka planı mağazaya ekler', async () => {
    store.files.value = new Map([['sayfa.png', entry('sayfa.png', 'design')]]);
    const pack = {
      version: 4, page: { widthMm: 80, heightMm: 80 }, designSize: { widthPx: 100, heightPx: 100 },
      files: { design: 'sayfa.png', background: 'otomatik arka plan.png' }, defaults: {} as never, items: [],
    };
    vi.mocked(engine.init).mockResolvedValue({
      pack, roles: { design: 'sayfa.png', background: null, stickers: [], ambiguous: false, single: true }, unmatchedRegions: [],
      messages: [{ level: 'info', code: 'SINGLE_SHEET', text: '…' }],
      syntheticBackground: { name: 'otomatik arka plan.png', bytes: new Uint8Array([9]), width: 100, height: 100 },
    } as never);
    expect(await place()).toBe(true);
    expect(vi.mocked(engine.init).mock.calls.at(-1)![0]).toMatchObject({ design: 'sayfa.png', background: null });
    const bg = store.files.value.get('otomatik arka plan.png');
    expect(bg).toMatchObject({ role: 'background', width: 100, height: 100 });
    expect(store.files.value.get('sayfa.png')!.role).toBe('design');
    expect(store.doc.value?.files.background).toBe('otomatik arka plan.png');
    expect(storage.saveFiles).toHaveBeenCalled();
  });

  it('addFiles tek sayfa kestirimini kurulum ekranı için saklar', async () => {
    store.files.value = new Map();
    vi.mocked(engine.roles).mockResolvedValueOnce({
      design: 'sayfa.png', background: null, stickers: [], ambiguous: false, single: true,
      sheet: { kind: 'flat', rgb: [200, 220, 140], transparentRatio: 0, coverage: 0.7, edgeCoverage: 0.98 },
    });
    await addFiles([file('sayfa.png')]);
    expect(store.files.value.get('sayfa.png')!.role).toBe('design');
    expect(store.sheetHint.value).toMatchObject({ file: 'sayfa.png', kind: 'flat', rgb: [200, 220, 140] });
    expect(store.notice.value).toBeNull();
  });

  it('addFiles PDF’in çizimli sayfasını PNG olarak ekler, kesim sayfasını atlar ve sayfa ölçüsünü alır', async () => {
    store.files.value = new Map();
    store.toasts.value = [];
    vi.mocked(rasterizePdf).mockResolvedValueOnce([
      { page: 1, kind: 'art', widthMm: 90.01, heightMm: 130, png: new Uint8Array([7, 7]) },
      { page: 2, kind: 'cut', widthMm: 90.01, heightMm: 130, png: null },
    ]);
    vi.mocked(engine.roles).mockResolvedValueOnce({ design: 'sayfa.png', background: null, stickers: [], ambiguous: false, single: true });
    await addFiles([file('sayfa.pdf')]);
    expect(engine.addFiles).toHaveBeenCalledWith([{ name: 'sayfa.png', bytes: new Uint8Array([7, 7]) }], expect.anything());
    expect(store.files.value.get('sayfa.png')!.role).toBe('design');
    expect(store.pageSetup.value).toEqual({ widthMm: 90, heightMm: null });
    const texts = store.toasts.value.map((t) => t.text);
    expect(texts).toContain('sayfa.pdf: kesim çizgisi sayfası atlandı, yalnızca çizim alındı.');
    expect(texts).toContain('Sayfa ölçüsü PDF\'ten alındı: 90 × 130 mm.');
  });

  it('addFiles sayfa genişliğini tasarım PNG’sinin dpi bilgisinden alır ve söyler', async () => {
    store.files.value = new Map();
    store.toasts.value = [];
    await addFiles([pngFile('design.png', a100x140), file('background.png')]);
    expect(store.pageSetup.value).toEqual({ widthMm: 100, heightMm: null });
    expect(store.toasts.value.map((t) => t.text)).toContain('Sayfa ölçüsü tasarımın dpi bilgisinden alındı: 100 × 140 mm.');
  });

  it('addFiles dpi ölçüsü güvenilir değilse sayfa genişliğine dokunmaz', async () => {
    store.files.value = new Map();
    await addFiles([pngFile('design.png', withDpi(pngHeader(1600, 2800), 350)), file('background.png')]);
    expect(store.pageSetup.value).toEqual({ widthMm: 80, heightMm: null });
  });

  it('tasarım değişmeden yeni sticker eklemek elle yazılan sayfa ölçüsünü ezmez', async () => {
    store.files.value = new Map();
    await addFiles([pngFile('design.png', a100x140), file('background.png')]);
    store.pageSetup.value = { widthMm: 90, heightMm: null };
    await addFiles([file('sticker.png')]);
    expect(store.pageSetup.value).toEqual({ widthMm: 90, heightMm: null });
  });

  it('setRole ile seçilen tam tasarımın dpi ölçüsü de alınır', () => {
    store.files.value.get('sticker.png')!.bytes = a100x140;
    setRole('sticker.png', 'design');
    expect(store.pageSetup.value).toEqual({ widthMm: 100, heightMm: null });
  });

  it('addFiles yalnızca kesim çizgisi olan PDF’i eklemez ve nedenini söyler; bozuk PDF hata verir', async () => {
    store.files.value = new Map();
    store.toasts.value = [];
    vi.mocked(rasterizePdf).mockResolvedValueOnce([{ page: 1, kind: 'cut', widthMm: 80, heightMm: 140, png: null }]);
    await addFiles([file('kahve kesim.pdf')]);
    expect(engine.addFiles).not.toHaveBeenCalled();
    expect(store.toasts.value.at(-1)).toMatchObject({ kind: 'warning', text: expect.stringContaining('yalnızca kesim çizgisi') });
    vi.mocked(rasterizePdf).mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'InvalidPDFException' }));
    await addFiles([file('eski.ai')]);
    expect(store.toasts.value.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('PDF uyumlu') });
    expect(busy.value).toBe(false);
  });

  it('addFiles aynı partideki PNG ile PDF adını çakıştırmaz', async () => {
    store.files.value = new Map();
    vi.mocked(rasterizePdf).mockResolvedValueOnce([{ page: 1, kind: 'art', widthMm: 80, heightMm: 140, png: new Uint8Array([5]) }]);
    vi.mocked(engine.roles).mockResolvedValueOnce({ design: 'washi.png', background: 'washi (2).png', stickers: [], ambiguous: false });
    await addFiles([file('washi.png'), file('washi.pdf')]);
    expect([...store.files.value.keys()]).toEqual(['washi.png', 'washi (2).png']);
  });

  it('addNewSticker PDF’i fiziksel ölçüsüyle yerleştirir ve tasarım dosyasının üzerine yazmaz', async () => {
    store.doc.value = {
      version: 4, page: { widthMm: 80, heightMm: 80 }, designSize: { widthPx: 800, heightPx: 800 },
      files: { design: 'design.png', background: 'background.png' }, defaults: {} as never, items: [],
    } as unknown as NonNullable<typeof store.doc.value>;
    vi.mocked(rasterizePdf).mockResolvedValueOnce([{ page: 1, kind: 'art', widthMm: 30, heightMm: 30, png: new Uint8Array([3]) }]);
    await addNewSticker(file('design.pdf'));
    expect(vi.mocked(rasterizePdf).mock.calls.at(-1)![1]).toMatchObject({ maxArtPages: 1 });
    const item = store.doc.value!.items.at(-1)!;
    expect(item.file).toBe('design (2).png');
    expect(item.scale * 100).toBeCloseTo(300, 6); // 30 mm × 10 px/mm, dosya 100 px
    expect(store.files.value.get('design.png')!.role).toBe('design');
  });

  it('newProject bekleyen kaydı bitirir, depoyu temizler ve mağazayı sıfırlar', async () => {
    const f = store.files.value.get('design.png')!;
    await newProject();
    await flushSaves();
    expect(engine.reset).toHaveBeenCalled();
    expect(storage.clear).toHaveBeenCalled();
    expect(store.files.value.size).toBe(0);
    expect(store.doc.value).toBeNull();
    expect(f.bitmap.close).toHaveBeenCalled();
  });

  it('restore kayıtlı dosyaları ve belgeyi geri yükler', async () => {
    const packJson = JSON.stringify({
      version: 4, page: { widthMm: 80, heightMm: 80 }, designSize: { widthPx: 100, heightPx: 100 },
      files: { design: 'design.png', background: 'background.png' }, items: [],
    });
    vi.mocked(storage.load).mockResolvedValueOnce({
      files: { files: [{ name: 'design.png', bytes: new Uint8Array([1]), role: 'design' }, { name: 'background.png', bytes: new Uint8Array([1]), role: 'background' }] },
      doc: { packJson, page: { widthMm: 80, heightMm: 80 }, presetId: 'white', messages: [], dismissed: [], selection: [] },
    });
    store.files.value = new Map();
    await restore();
    expect(store.files.value.size).toBe(2);
    expect(store.doc.value?.page.heightMm).toBe(80);
    expect(store.presetId.value).toBe('white');
    expect(store.rolesLocked.value).toBe(true);
  });
});

describe('boşluk açma', () => {
  /** 10 px = 1 mm; iki 10 mm'lik kare arasında 1 mm. */
  const closePack = (): Pack => ({
    version: 4, page: { widthMm: 80, heightMm: 80 }, designSize: { widthPx: 800, heightPx: 800 },
    files: { design: 'design.png', background: 'background.png' }, defaults: { ...DEFAULT_SETTINGS },
    items: [200, 310].map((x, k) => ({ id: `i${k + 1}`, file: 'sticker.png', x, y: 300, scale: 1, rotationDeg: 0, printOnly: false, needsReview: false, matchScore: 0.9, overrides: {} })),
  });
  const settle = () => new Promise((r) => setTimeout(r, 200));
  beforeEach(() => {
    store.toasts.value = []; store.initMessages.value = []; store.presetId.value = 'white';
    vi.mocked(engine.cuts).mockImplementation((async (pack: Pack, h: { onCut: (id: string, key: string, points: { x: number; y: number }[], stats: unknown) => void }) => {
      for (const i of pack.items) h.onCut(i.id, cutKey(pack, i), [[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([dx, dy]) => ({ x: i.x + dx, y: i.y + dy })), { anchors: 4, lines: 4, minMm: 1, ms: 1 });
      return { messages: [] };
    }) as never);
    vi.mocked(engine.init).mockImplementation((async () => ({ pack: closePack(), roles: {}, unmatchedRegions: [], messages: [] })) as never);
  });
  const xs = () => store.doc.value!.items.map((i) => i.x);

  it('yerleştirmeden sonra bir kez kendisi açar, söyler ve tek dokunuşla geri alınır', async () => {
    await place();
    await settle();
    expect(xs()[1] - xs()[0]).toBeGreaterThanOrEqual(120);
    expect(xs()[1] - xs()[0]).toBeLessThan(121);
    expect(store.initMessages.value.some((m) => m.code === 'ARRANGED')).toBe(true);
    const t = store.toasts.value.find((q) => q.action?.label === 'Geri al')!;
    expect(t.text).toContain('2 sticker');
    t.action!.run();
    await settle();
    expect(xs()).toEqual([200, 310]); // ve yeniden kendiliğinden kaydırmaz
  });

  it('⌘Z tek adımda geri alır', async () => {
    await place();
    await settle();
    undo();
    await settle();
    expect(xs()).toEqual([200, 310]);
  });

  it('⌘Z\'den sonra bildirimdeki Geri al ters yöne kaydırmaz; elle oynatılana dokunmaz', async () => {
    await place();
    await settle();
    const undoIt = store.toasts.value.find((q) => q.action?.label === 'Geri al')!.action!.run;
    undo();
    undoIt();
    expect(xs()).toEqual([200, 310]);

    await place();
    await settle();
    const again = store.toasts.value.filter((q) => q.action?.label === 'Geri al').at(-1)!.action!.run;
    setPlacement(new Map([['i2', { x: 400 }]]));
    again();
    expect(xs()).toEqual([200, 400]);
  });

  it('kesimler bitmeden kullanıcı yer değiştirirse kendiliğinden kaydırmaz', async () => {
    const quick = vi.mocked(engine.cuts).getMockImplementation()!;
    vi.mocked(engine.cuts).mockImplementation((async (...a: Parameters<typeof quick>) => { await new Promise((r) => setTimeout(r, 160)); return quick(...a); }) as never);
    await place();
    setPlacement(new Map([['i2', { x: 305 }]]));
    await new Promise((r) => setTimeout(r, 600));
    expect(store.cuts.size).toBe(2);
    expect(xs()).toEqual([200, 305]);
  });

  it('düğmeye yeniden basmak 1.5 mm sınırını aşmaz ve yapacak iş kalmadıysa false döner', async () => {
    vi.mocked(engine.init).mockImplementation((async () => { const pack = closePack(); pack.items[1].x = 260; return { pack, roles: {}, unmatchedRegions: [], messages: [] }; }) as never);
    await place();
    await settle();
    for (let k = 0; k < 3; k++) { arrangeNow(); await settle(); }
    expect(arrangeNow()).toBe(false);
    expect(200 - xs()[0]).toBeLessThanOrEqual(15);
    expect(xs()[1] - 260).toBeLessThanOrEqual(15);
  });

  it('arka plana çizili öğenin kopyası arka plana çizili sayılmaz', async () => {
    vi.mocked(engine.init).mockImplementation((async () => { const pack = closePack(); pack.items[0].inBackground = true; pack.items[1].x = 600; return { pack, roles: {}, unmatchedRegions: [], messages: [] }; }) as never);
    await place();
    store.selection.value = new Set(['i1']);
    duplicateSelected();
    expect(store.doc.value!.items.map((i) => i.inBackground ?? false)).toEqual([true, false, false]);
  });

  it('arrangeNow boşluk yeterliyse belgeyi değiştirmez', async () => {
    vi.mocked(engine.init).mockImplementation((async () => { const pack = closePack(); pack.items[1].x = 500; return { pack, roles: {}, unmatchedRegions: [], messages: [] }; }) as never);
    await place();
    await settle();
    const doc = store.doc.value;
    arrangeNow();
    expect(store.doc.value).toBe(doc);
  });

  it('yeni projede varsayılan stil beyaz kenar', async () => {
    store.presetId.value = 'snug';
    await newProject();
    expect(store.presetId.value).toBe('white');
  });
});
