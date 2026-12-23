// Kullanım: STICKERS_DIR=~/Desktop/stickers npm run bench -- [pack adı …] [--style white|snug] [--json çıktı.json] [--png klasör]
// Gerçek pack'lerde yerleştirme ve kesim kalitesini ölçer. Çizimler repo'ya girmez; yalnızca sayılar yazılır.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadFile } from '../src/cli/files';
import { encodePng } from '../src/cli/png';
import { initPack, computeCutsDetailed, renderPackPreview, type LoadedFile } from '../src/core/pipeline';
import { CUT_PRESETS, itemLabel, mmPerDesignPx, nfc, type Pack } from '../src/core/project';
import { compositeOverWhite } from '../src/core/render';
import { polylineDistance } from '../src/core/checks';
import { flattenClosedPath, itemMatrix } from '../src/core/geometry';

interface Case { name: string; dir: string; design: string; background: string; stickers?: string; page?: { widthMm: number; heightMm: number }; expected?: number }
const root = (process.env.STICKERS_DIR ?? join(homedir(), 'Desktop/stickers')).replace(/^~/, homedir());
const CASES: Case[] = [
  { name: 'kis', dir: join(homedir(), 'Downloads/ikura kış pack'), design: 'kışşş pack.png', background: 'kışşş pack arka.png', expected: 20 },
  { name: 'kahve', dir: 'çay ve kahve', design: 'bases/turk kahvesi.png', background: 'bases/turk kahvesi arka.png', stickers: 'assets', page: { widthMm: 80, heightMm: 140 } },
  { name: 'cay', dir: 'çay ve kahve', design: 'bases/cay sticker pack1.png', background: 'bases/cay sticker pack arkaplan.png', stickers: 'assets' },
  { name: 'kedi1', dir: 'kedi 1', design: 'minik kedolar 1.png', background: 'minik kedolar arkaplan.png' },
  { name: 'kedi2', dir: 'kedi 2', design: 'kedolar pack2.png', background: 'kedolar arkaplan 2.png' },
  { name: 'summer', dir: 'summer stickers', design: 'windy summer pack.PNG', background: 'windy summer arkaplan.PNG' },
  { name: 'sinema', dir: 'sticker ikraaaa', design: 'sinema pack.png', background: 'sinema pack arkaplan.png' },
  { name: 'orgu', dir: 'örgü pack', design: 'örgü pack son.PNG', background: 'örgü pack arkaplan.PNG', page: { widthMm: 80, heightMm: 140 } },
  { name: 'saiki', dir: 'saiki pack', design: 'saiki pack son.png', background: 'saiki son.png' },
  { name: 'latte', dir: 'ice latte küçük', design: 'ice latteee.png', background: 'ice latteee arka.png' },
  { name: 'cinephile', dir: 'cinefil pack', design: 'cinephile2 2.png', background: 'cinephile 2 arkaplan.png' },
];

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  style: { type: 'string', default: 'white' }, json: { type: 'string' }, png: { type: 'string' }, reject: { type: 'string' } } });

/** Diskteki ad NFC ya da NFD olabilir; klasörü gezip gerçek yolu bulur. */
function onDisk(base: string, rel: string): string {
  let p = base;
  for (const part of rel.split('/')) {
    const hit = readdirSync(p).find((n) => nfc(n) === nfc(part));
    if (!hit) throw new Error(`yok: ${p}/${part}`);
    p = join(p, hit);
  }
  return p;
}
const pngs = (dir: string) => readdirSync(dir).filter((f) => /\.png$/i.test(f) && !f.startsWith('.'));

/** Öğenin tasarımda kapladığı opak piksellerde ortalama renk farkı ve "belirgin yanlış" (> 60) piksel oranı. */
function residual(pack: Pack, files: Map<string, LoadedFile>, index: number): { mean: number; bad: number } | null {
  const item = pack.items[index];
  if (item.file === null) return null;
  const a = files.get(item.file)!, design = compositeOverWhite(files.get(pack.files.design)!.raster);
  const m = itemMatrix(item, a.width, a.height), k = a.raster.width / a.width;
  const det = m[0] * m[3] - m[1] * m[2], R = a.raster;
  // Her tasarım pikselini sticker'da alan ortalamasıyla örnekle (küçültme oranı ~3–10).
  const cx = (x: number, y: number) => [((m[3] * (x - m[4]) - m[2] * (y - m[5])) / det) * k, ((-m[1] * (x - m[4]) + m[0] * (y - m[5])) / det) * k];
  const half = Math.hypot(a.width, a.height) / 2 * item.scale, n = 4;
  let sum = 0, bad = 0, count = 0;
  for (let y = Math.max(0, Math.floor(item.y - half)); y < Math.min(design.height, item.y + half); y++) {
    for (let x = Math.max(0, Math.floor(item.x - half)); x < Math.min(design.width, item.x + half); x++) {
      let r = 0, g = 0, b = 0, solid = true;
      for (let j = 0; j < n && solid; j++) for (let i = 0; i < n; i++) {
        const [u, v] = cx(x + (i + 0.5) / n, y + (j + 0.5) / n), ui = Math.floor(u), vi = Math.floor(v);
        if (ui < 0 || vi < 0 || ui >= R.width || vi >= R.height || R.data[(vi * R.width + ui) * 4 + 3] < 250) { solid = false; break; }
        const o = (vi * R.width + ui) * 4; r += R.data[o]; g += R.data[o + 1]; b += R.data[o + 2];
      }
      if (!solid) continue;
      const o = (y * design.width + x) * 4, q = n * n;
      const d = Math.max(Math.abs(r / q - design.data[o]), Math.abs(g / q - design.data[o + 1]), Math.abs(b / q - design.data[o + 2]));
      sum += d; count++; if (d > 60) bad++;
    }
  }
  return count ? { mean: sum / count, bad: bad / count } : null;
}

const out: Record<string, unknown> = {};
for (const c of CASES) {
  if (positionals.length && !positionals.includes(c.name)) continue;
  try {
    const dir = c.dir.startsWith('/') ? onDisk('/', c.dir.slice(1)) : onDisk(root, c.dir);
    const designPath = onDisk(dir, c.design), bgPath = onDisk(dir, c.background);
    const stickerDir = c.stickers ? onDisk(dir, c.stickers) : dir;
    // Aynı klasördeki diğer sayfa görselleri (tasarım boyutunda opak) sticker değildir.
    const design = loadFile(designPath, nfc(c.design)), background = loadFile(bgPath, nfc(c.background));
    const files = new Map<string, LoadedFile>([[design.name, design], [background.name, background]]);
    for (const f of pngs(stickerDir)) {
      const p = join(stickerDir, f);
      if (p === designPath || p === bgPath) continue;
      const l = loadFile(p, nfc(f));
      if (l.width === design.width && l.height === design.height) continue;
      files.set(l.name, l);
    }
    let t = performance.now();
    const res = initPack([...files.values()], { design: design.name, background: background.name, ...(c.page ? { page: c.page } : {}), ...(values.reject ? { match: { rejectBelow: Number(values.reject) } } : {}) });
    const placeMs = performance.now() - t, pack = res.pack;
    if (!pack) { console.log(`${c.name}: HATA ${res.messages.map((m) => m.text).join(' ')}`); continue; }
    const preset = CUT_PRESETS.find((p) => p.id === values.style)!;
    Object.assign(pack.defaults, preset.settings);
    t = performance.now();
    const { cuts, details, messages } = computeCutsDetailed(pack, files);
    const cutMs = performance.now() - t, mm = mmPerDesignPx(pack).x;
    const items = pack.items.map((item, i) => {
      const d = details.get(item.id), r = residual(pack, files, i);
      return { label: itemLabel(item), region: item.file === null, x: item.x * mm, y: item.y * mm, scale: item.scale, rot: item.rotationDeg, score: item.matchScore,
        mean: r?.mean ?? null, bad: r?.bad ?? null, anchors: d?.shape.stats.anchors ?? null, minMm: d ? d.shape.clearance.minMm : null, ms: d?.shape.stats.ms ?? null };
    });
    const flat = [...cuts.values()].map((p) => flattenClosedPath(p, 0.5));
    let gap = Infinity;
    for (let i = 0; i < flat.length; i++) for (let j = 0; j < i; j++) gap = Math.min(gap, polylineDistance(flat[i], flat[j]) * mm);
    const placed = items.filter((i) => !i.region && (i.bad ?? 1) < 0.1).length, wrong = items.filter((i) => !i.region && (i.bad ?? 1) >= 0.1).length;
    const anchors = items.reduce((s, i) => s + (i.anchors ?? 0), 0);
    out[c.name] = { page: pack.page, placeMs, cutMs, placed, wrong, regions: items.filter((i) => i.region).length, anchors, cuts: cuts.size, gap, items, messages: [...res.messages, ...messages].map((m) => `${m.code}: ${m.text}`) };
    console.log(`${c.name.padEnd(10)} doğru ${String(placed).padStart(2)}${c.expected ? `/${c.expected}` : ''}  yanlış ${wrong}  bölge ${items.filter((i) => i.region).length}  kullanılmayan ${res.messages.filter((m) => m.code === 'UNUSED_STICKER').length}`
      + ` | kesim ${cuts.size}, nokta ${anchors} (ort ${(anchors / Math.max(1, cuts.size)).toFixed(1)}, en çok ${Math.max(...items.map((i) => i.anchors ?? 0))}) | en az pay ${Math.min(...items.map((i) => i.minMm ?? Infinity)).toFixed(2)} mm | boşluk ${gap.toFixed(2)} mm | yer ${(placeMs / 1000).toFixed(1)} s, kesim ${(cutMs / 1000).toFixed(1)} s`);
    if (values.png) {
      if (!existsSync(values.png)) mkdirSync(values.png, { recursive: true });
      writeFileSync(join(values.png, `${c.name}.png`), encodePng(renderPackPreview(pack, files, cuts)));
      writeFileSync(join(values.png, `${c.name}.pack.json`), JSON.stringify(pack));
    }
  } catch (e) { console.log(`${c.name}: atlandı (${(e as Error).message})`); }
}
if (values.json) writeFileSync(values.json, JSON.stringify(out, null, 1));
