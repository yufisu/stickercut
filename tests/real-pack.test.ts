import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { run, type Io } from '../src/cli/run';
import { parsePack } from '../src/core/project';
import { computeCutsDetailed, packAssetNames, type LoadedFile } from '../src/core/pipeline';
import { loadFile, resolveOnDisk } from '../src/cli/files';
import { isG1 } from '../src/core/spline';

const root = process.env.STICKERS_DIR;

describe.skipIf(!root)('gerçek pack: Türk kahvesi', () => {
  it('13 kopyayı bulur ve 2 sayfalı PDF üretir', async () => {
    const lines: string[] = [];
    const io: Io = { out: (s) => lines.push(s), err: (s) => lines.push(s) };
    const out = mkdtempSync(join(tmpdir(), 'sc-real-'));
    const packPath = join(out, 'kahve.pack.json');
    const code = await run([
      'init', join(root!, 'çay ve kahve'),
      '--design', 'bases/turk kahvesi.png', '--background', 'bases/turk kahvesi arka.png',
      '--page', '80x140', '-o', packPath, '--json',
    ], io);
    console.log(lines.join('\n'));
    expect(code).toBe(0);
    const pack = JSON.parse(readFileSync(packPath, 'utf8'));
    console.log(pack.items.map((i: { id: string; file: string; matchScore: number }) => `${i.id} ${i.file} ${i.matchScore}`).join('\n'));
    expect(pack.items).toHaveLength(13);
    const counts: Record<string, number> = {};
    for (const i of pack.items as { file: string | null }[]) { const k = i.file?.split('/').pop() ?? 'bölge'; counts[k] = (counts[k] ?? 0) + 1; }
    // 10 fincan kendi PNG'siyle; klasörde baklava PNG'si yok, 3 baklava başka sticker'a benzetilmeden tasarımdan kesilir.
    expect(counts).toEqual({ 'kahve3.png': 3, 'kahvee.png': 3, 'kahve.png': 2, 'finncan.png': 2, 'bölge': 3 });
    for (const i of pack.items as { file: string | null; matchScore: number }[]) if (i.file) expect(i.matchScore).toBeGreaterThan(0.8);

    expect(await run(['build', packPath], io)).toBe(0);
    const doc = await PDFDocument.load(readFileSync(join(out, 'kahve.pack.pdf')));
    expect(doc.getPageCount()).toBe(2);
    console.log('çıktı klasörü:', out);

    // Kesim kalitesi: tamamen kübik, G1, az nokta, 1 mm beyaz kenarın en az 0.75 mm'si duruyor.
    const parsed = parsePack(readFileSync(packPath, 'utf8'));
    const assets = new Map<string, LoadedFile>(packAssetNames(parsed, true).map((n) => [n, loadFile(resolveOnDisk(dirname(packPath), n), n)]));
    const { cuts, details } = computeCutsDetailed(parsed, assets);
    const rows: string[] = [];
    for (const item of parsed.items) {
      const d = details.get(item.id)!, pts = cuts.get(item.id)!;
      rows.push(`${item.id} anchors=${d.shape.stats.anchors} lines=${d.shape.stats.lines} G1=${isG1(pts)} min=${d.shape.clearance.minMm.toFixed(2)}mm ms=${d.shape.stats.ms.toFixed(0)}`);
      expect(d.shape.stats.lines, item.id).toBe(0);
      expect(isG1(pts), item.id).toBe(true);
      expect(d.shape.stats.anchors, item.id).toBeGreaterThanOrEqual(3);
      expect(d.shape.stats.anchors, item.id).toBeLessThanOrEqual(8);
      expect(d.shape.clearance.minMm, item.id).toBeGreaterThanOrEqual(0.75);
    }
    console.log(rows.join('\n'));
  });
});
