import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { makeScene, type ScenePlacement } from '../helpers/scene';
import { encodePng } from '../../src/cli/png';
import { withDpi } from '../helpers/png-dpi';

/** Sentetik pack: tasarım + arka plan + 4 sticker PNG'si test anında üretilir (repo'ya PNG girmez). */
function writeFixtures(dir: string, placements?: ScenePlacement[]): string[] {
  mkdirSync(dir, { recursive: true });
  const s = makeScene(placements);
  const files: [string, Parameters<typeof encodePng>[0]][] = [
    ['tasarim.png', s.design], ['arka.png', s.background],
    ...s.stickers.map((st): [string, typeof st.raster] => [st.file, st.raster]),
  ];
  return files.map(([name, raster]) => {
    const p = join(dir, name);
    writeFileSync(p, encodePng(raster));
    return p;
  });
}

/** iPad (dokunmatik) projesinde paylaşım menüsü yerine navigator.share stub'ı dosyayı sayfada tutar. */
async function stubShare(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: { files: File[] }) => {
        const bytes = new Uint8Array(await data.files[0].arrayBuffer());
        (window as unknown as { __shared: unknown }).__shared = { name: data.files[0].name, bytes: Array.from(bytes) };
      },
    });
  });
}

async function exportedPdf(page: Page, trigger: () => Promise<void>, touch: boolean): Promise<Uint8Array> {
  if (!touch) {
    const download = page.waitForEvent('download');
    await trigger();
    return readFileSync((await (await download).path())!);
  }
  await trigger();
  // Dokunmatikte dosya hazır olunca "Paylaş" düğmeli bildirim çıkar.
  await page.getByRole('button', { name: 'Paylaş' }).click();
  await page.waitForFunction(() => (window as unknown as { __shared?: unknown }).__shared, null, { timeout: 60_000 });
  const shared = await page.evaluate(() => (window as unknown as { __shared: { bytes: number[] } }).__shared);
  return new Uint8Array(shared.bytes);
}

test('dosya yükle → yerleştir → sticker seç ve it → PDF al', async ({ page }, testInfo) => {
  const touch = testInfo.project.name === 'ipad';
  if (touch) await stubShare(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  const paths = writeFixtures(testInfo.outputPath('fixtures'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'stickercut' })).toBeVisible();
  await page.locator('#picker').setInputFiles(paths);
  await expect(page.locator('.file-card')).toHaveCount(6);
  await expect(page.locator('.file-card.design .name')).toHaveText('tasarim.png');
  await expect(page.locator('.file-card.background .name')).toHaveText('arka.png');
  await expect(page.locator('#place')).toBeEnabled();

  await page.locator('#place').click();
  await expect(page.locator('.editor')).toBeVisible();
  if (touch) {
    // Alt sayfadaki katman listesi: soldan kayan panel
    await page.getByRole('button', { name: 'Katmanlar' }).click();
  }
  await expect(page.locator('.layer .badge.ok').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.layer')).toHaveCount(4);

  // Katman satırından seç → denetçide konum alanları; ok tuşuyla 0.1 mm it
  await page.locator('.layer').first().click();
  if (touch) {
    await page.locator('.scrim').click();
    await page.locator('.sheet .grip').dispatchEvent('pointerdown', { clientY: 900, pointerId: 1 });
    await page.locator('.sheet .grip').dispatchEvent('pointerup', { clientY: 700, pointerId: 1 });
  }
  const x = page.getByLabel('X konumu');
  await expect(x).toBeVisible();
  const before = Number(await x.inputValue());
  await page.locator('.stage-canvas').focus();
  await page.keyboard.press('ArrowRight');
  await expect(x).toHaveValue(String(Math.round((before + 0.1) * 10) / 10));

  const bytes = await exportedPdf(page, () => page.locator('#pdf').click(), touch);
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(2);
  expect(errors).toEqual([]);
});

test('tek sayfa modu: yalnızca sticker sayfası → şekiller bulunur → PDF', async ({ page }, testInfo) => {
  const touch = testInfo.project.name === 'ipad';
  if (touch) await stubShare(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  const dir = testInfo.outputPath('tek');
  mkdirSync(dir, { recursive: true });
  const sheet = join(dir, 'sayfa.png');
  writeFileSync(sheet, encodePng(makeScene().design));
  await page.goto('/');
  await page.locator('#picker').setInputFiles([sheet]);
  await expect(page.locator('.file-card')).toHaveCount(1);
  await expect(page.locator('.file-card.design .name')).toHaveText('sayfa.png');
  await expect(page.locator('.single-sheet')).toContainText('Tek sayfa modu');
  await expect(page.locator('.single-sheet')).toContainText('#c8dc8c');
  await expect(page.locator('#place')).toBeEnabled();

  await page.locator('#place').click();
  await expect(page.locator('.editor')).toBeVisible();
  if (touch) await page.getByRole('button', { name: 'Katmanlar' }).click();
  await expect(page.locator('.layer')).toHaveCount(4);
  await expect(page.locator('.layer .badge.ok')).toHaveCount(4, { timeout: 60_000 });
  if (touch) await page.locator('.scrim').click();

  const bytes = await exportedPdf(page, () => page.locator('#pdf').click(), touch);
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(2);
  expect(errors).toEqual([]);
});

test('tasarım PNG\'sinin dpi bilgisi sayfa ölçüsünü ve PDF boyutunu belirler', async ({ page }, testInfo) => {
  const touch = testInfo.project.name === 'ipad';
  if (touch) await stubShare(page);
  const paths = writeFixtures(testInfo.outputPath('fixtures'));
  writeFileSync(paths[0], withDpi(encodePng(makeScene().design), 406.4)); // 800×1200 px → 50 × 75 mm
  await page.goto('/');
  await page.locator('#picker').setInputFiles(paths);
  await expect(page.locator('.file-card.design .name')).toHaveText('tasarim.png');
  await expect(page.getByLabel('Sayfa genişliği (mm)')).toHaveValue('50');
  await page.locator('#place').click();
  await expect(page.locator('.editor')).toBeVisible();
  const out = await PDFDocument.load(await exportedPdf(page, () => page.locator('#pdf').click(), touch));
  expect(out.getPage(0).getWidth() / 72 * 25.4).toBeCloseTo(50, 1);
  expect(out.getPage(0).getHeight() / 72 * 25.4).toBeCloseTo(75, 1);
});

test('PDF yükle: çizimli sayfa PNG olur, kesim sayfası atlanır, sayfa ölçüsü PDF\'ten gelir', async ({ page }, testInfo) => {
  const touch = testInfo.project.name === 'ipad';
  if (touch) await stubShare(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  // 90 mm genişliğinde iki sayfalık PDF: 1. sayfa sticker sayfasının görüntüsü, 2. sayfa yalnızca kırmızı kesim çizgileri.
  const scene = makeScene();
  const src = await PDFDocument.create();
  const wPt = (90 / 25.4) * 72, hPt = (wPt * scene.design.height) / scene.design.width;
  const art = src.addPage([wPt, hPt]);
  art.drawImage(await src.embedPng(encodePng(scene.design)), { x: 0, y: 0, width: wPt, height: hPt });
  const cut = src.addPage([wPt, hPt]);
  for (const [x, y] of [[60, 80], [180, 90], [90, 220], [190, 230]]) cut.drawCircle({ x, y, size: 40, borderColor: rgb(0.9, 0.1, 0.15), borderWidth: 1 });
  const dir = testInfo.outputPath('pdf');
  mkdirSync(dir, { recursive: true });
  const pdfPath = join(dir, 'sayfa.pdf');
  writeFileSync(pdfPath, await src.save());

  await page.goto('/');
  await page.locator('#picker').setInputFiles([pdfPath]);
  await expect(page.locator('.file-card')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.file-card.design .name')).toHaveText('sayfa.png');
  await expect(page.getByLabel('Sayfa genişliği (mm)')).toHaveValue('90');
  await expect(page.locator('.single-sheet')).toContainText('Tek sayfa modu');
  await expect(page.locator('#place')).toBeEnabled();

  await page.locator('#place').click();
  await expect(page.locator('.editor')).toBeVisible();
  if (touch) await page.getByRole('button', { name: 'Katmanlar' }).click();
  await expect(page.locator('.layer')).toHaveCount(4);
  await expect(page.locator('.layer .badge.ok')).toHaveCount(4, { timeout: 60_000 });
  if (touch) await page.locator('.scrim').click();

  const bytes = await exportedPdf(page, () => page.locator('#pdf').click(), touch);
  const out = await PDFDocument.load(bytes);
  expect(out.getPageCount()).toBe(2);
  expect(out.getPage(0).getWidth()).toBeCloseTo(wPt, 0);
  expect(errors).toEqual([]);
});

test('yakın sticker\'lar yerleştirince kendiliğinden aralanır, bildirimden geri alınır, düğmeyle yeniden açılır', async ({ page }, testInfo) => {
  const touch = testInfo.project.name === 'ipad';
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // Çizimler arası 3 mm; 1 mm beyaz kenarla kesimler arası 1 mm kalır.
  await page.goto('/');
  await page.locator('#picker').setInputFiles(writeFixtures(testInfo.outputPath('yakin'), [
    { file: 'cay.png', x: 220, y: 260, scale: 0.5 }, { file: 'kahve.png', x: 430, y: 260, scale: 0.5 }, { file: 'baklava.png', x: 300, y: 880, scale: 0.5 },
  ]));
  await expect(page.locator('#place')).toBeEnabled();
  await page.locator('#place').click();
  const toast = page.locator('.toast', { hasText: '2 sticker en çok 0.5 mm kaydırıldı' });
  await expect(toast).toBeVisible({ timeout: 60_000 });

  if (touch) {
    await page.locator('.sheet .grip').dispatchEvent('pointerdown', { clientY: 900, pointerId: 1 });
    await page.locator('.sheet .grip').dispatchEvent('pointerup', { clientY: 700, pointerId: 1 });
  }
  await page.getByRole('tab', { name: /Kontrol/ }).click();
  await expect(page.locator('.inspector')).toContainText(/3 kesim · toplam \d+ nokta/);
  await expect(page.locator('.inspector')).toContainText('cay (0.5 mm)');
  await expect(page.getByRole('button', { name: 'Boşlukları aç' })).toHaveCount(0);

  await toast.getByRole('button', { name: 'Geri al' }).click();
  await expect(page.locator('.inspector')).toContainText(/arasındaki boşluk 1\.\d mm/);
  await page.getByRole('button', { name: 'Boşlukları aç' }).click();
  await expect(page.locator('.inspector')).not.toContainText('arasındaki boşluk');
  expect(errors).toEqual([]);
});
