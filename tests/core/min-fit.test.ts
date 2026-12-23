import { describe, it, expect } from 'vitest';
import { fitMinimal } from '../../src/core/min-fit';
import { fitG1Closed, isG1, resampleClosed, selfIntersects, tangentsClosed } from '../../src/core/spline';
import { flattenClosedPath, pointSegmentDistanceSquared, type Coord } from '../../src/core/geometry';

/** Kutupsal eğri, 0.1 mm aralıkla, saat yönünde (y aşağı). */
function polar(r: (a: number) => number): Coord[] {
  const pts = Array.from({ length: 2000 }, (_, i) => { const a = (i / 2000) * 2 * Math.PI; return { x: 30 + r(a) * Math.cos(a), y: 30 + r(a) * Math.sin(a) }; });
  return resampleClosed(pts, 0.1);
}
/** Motorun kendi ölçümünden bağımsız: iki yönde en büyük uzaklık. */
function deviation(a: Coord[], b: Coord[]): number {
  const one = (p: Coord[], q: Coord[]) => Math.max(...p.map((v) => { let m = Infinity; for (let i = 0; i < q.length; i++) m = Math.min(m, pointSegmentDistanceSquared(v, q[i], q[(i + 1) % q.length])); return Math.sqrt(m); }));
  return Math.max(one(a, b), one(b, a));
}

const SHAPES: [string, Coord[], number][] = [
  ['daire', polar(() => 12), 4],
  ['beş kollu yıldız', polar((a) => 12 + 2.6 * Math.cos(5 * a)), 10],
  ['asimetrik leke', polar((a) => 14 + 3 * Math.cos(2 * a + 0.4) + 1.6 * Math.sin(3 * a) + 0.7 * Math.cos(5 * a)), 9],
];

describe('fitMinimal', () => {
  for (const [name, contour, most] of SHAPES) it(`${name}: en çok ${most} noktayla 0.2 mm içinde, pürüzsüz ve kıvrımsız`, () => {
    const fit = fitMinimal(contour, { tolerance: 0.2, minRadius: 0.5 });
    expect(fit).not.toBeNull();
    const flat = flattenClosedPath(fit!.path, 0.005);
    expect(deviation(flat, contour)).toBeLessThanOrEqual(0.205);
    expect(fit!.path.length).toBeGreaterThanOrEqual(3);
    expect(fit!.path.length).toBeLessThanOrEqual(most);
    expect(isG1(fit!.path)).toBe(true);
    expect(selfIntersects(flat)).toBe(false);
    expect(fit!.minRadius).toBeGreaterThanOrEqual(0.5);
  });

  it('eski açgözlü yöntemden belirgin az nokta kullanır', () => {
    const contour = SHAPES[2][1];
    const old = fitG1Closed(contour, tangentsClosed(contour), 0.2);
    expect(fitMinimal(contour, { tolerance: 0.2, minRadius: 0.5 })!.path.length).toBeLessThan(old.length);
  });

  it('çizilemeyecek kadar sivri isteğe uymayan şekilde null döner, takılmaz', () => {
    // 0.3 mm yarıçaplı dişler: en küçük yarıçap 3 mm iken tolerans içinde kalmak olanaksız.
    const gear = polar((a) => 10 + 0.9 * Math.cos(40 * a));
    expect(fitMinimal(gear, { tolerance: 0.1, minRadius: 3 })).toBeNull();
  });
});
