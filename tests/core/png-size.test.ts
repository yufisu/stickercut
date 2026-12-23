import { describe, it, expect } from 'vitest';
import { pngPageMm } from '../../src/core/png-size';
import { pngHeader, withDpi } from '../helpers/png-dpi';

const size = (w: number, h: number, dpi: number) => pngPageMm(withDpi(pngHeader(w, h), dpi));

describe('pngPageMm', () => {
  // Gerçek Procreate sayfaları: mm ile kurulmuş, 350 dpi.
  it.each([
    [1102, 1929, 80, 140], [1378, 1929, 100, 140], [1378, 2067, 100, 150], [717, 1020, 52, 74],
  ])('%i×%i px, 350 dpi → %i × %i mm', (w, h, widthMm, heightMm) => {
    expect(size(w, h, 350)).toEqual({ widthMm, heightMm });
  });

  it('tam milimetreye oturmayan ölçüye güvenmez (1600×2800, 350 dpi aslında 80×140 basılıyor)', () => {
    expect(size(1600, 2800, 350)).toBeNull();
  });

  it('ekran dpi’ına güvenmez (yanlışlıkla tam mm çıksa da)', () => {
    expect(size(720, 1440, 72)).toBeNull(); // 254 × 508 mm
  });

  it('dpi bilgisi yoksa, birimi metre değilse ya da eksenler farklıysa null', () => {
    const png = pngHeader(1378, 1929);
    expect(pngPageMm(png)).toBeNull();
    expect(pngPageMm(withDpi(png, 350, 350, 0))).toBeNull();
    expect(pngPageMm(withDpi(png, 350, 300))).toBeNull();
  });

  it('PNG olmayan ya da yarım kalmış veride hata vermez', () => {
    expect(pngPageMm(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(pngPageMm(withDpi(pngHeader(1378, 1929), 350).subarray(0, 45))).toBeNull();
  });
});
