/**
 * Sticker'ı tasarımda bulma: çizim arka planın üstüne bindirilir ve sonuç tasarımla piksel piksel karşılaştırılır.
 * Aynı çizim doğru yerdeyse fark sıfıra iner; silüeti benzeyen başka bir çizimde inmez.
 */
import { type Raster, labelComponents, dilateSquare } from './raster';

/** Önceden çarpılmış RGBA; k. düzeyin pikseli tabanda 2^k piksele denktir. */
interface Level { w: number; h: number; data: Uint8Array }
export interface Pyramid { width: number; height: number; levels: Level[]; /** Düzey başına renk geçişlerinin birikimli toplamı (kaba taramada düz alanları atlamak için). */ edges?: Float64Array[] }
/** Kaynak görselin merkezi (tasarım px), ölçeği (tasarım px / raster px) ve saat yönünde açısı (radyan). */
export interface Placement { cx: number; cy: number; s: number; angle: number }

function half(p: Level, x0 = 0, y0 = 0, x1 = Infinity, y1 = Infinity, into?: Level): Level {
  const w = Math.ceil(p.w / 2), h = Math.ceil(p.h / 2);
  const out = into ?? { w, h, data: new Uint8Array(w * h * 4) };
  const { data: s } = p, d = out.data;
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    const r0 = 2 * y * p.w, r1 = Math.min(p.h - 1, 2 * y + 1) * p.w;
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const c0 = 2 * x, c1 = Math.min(p.w - 1, c0 + 1), o = (y * w + x) * 4;
      const a = (r0 + c0) * 4, b = (r0 + c1) * 4, c = (r1 + c0) * 4, e = (r1 + c1) * 4;
      for (let k = 0; k < 4; k++) d[o + k] = (s[a + k] + s[b + k] + s[c + k] + s[e + k] + 2) >> 2;
    }
  }
  return out;
}

export function buildPyramid(r: Raster, minSize = 12): Pyramid {
  const n = r.width * r.height, data = new Uint8Array(n * 4), s = r.data;
  for (let o = 0; o < n * 4; o += 4) {
    const a = s[o + 3];
    if (!a) continue;
    if (a === 255) { data[o] = s[o]; data[o + 1] = s[o + 1]; data[o + 2] = s[o + 2]; data[o + 3] = 255; continue; }
    data[o] = (s[o] * a + 127) / 255; data[o + 1] = (s[o + 1] * a + 127) / 255; data[o + 2] = (s[o + 2] * a + 127) / 255; data[o + 3] = a;
  }
  const levels: Level[] = [{ w: r.width, h: r.height, data }];
  while (Math.max(levels[levels.length - 1].w, levels[levels.length - 1].h) > minSize) levels.push(half(levels[levels.length - 1]));
  return { width: r.width, height: r.height, levels };
}

export const clonePyramid = (p: Pyramid): Pyramid => ({ width: p.width, height: p.height, levels: p.levels.map((l) => ({ ...l, data: l.data.slice() })) });

/** Sticker'ın görünen kısmı: açıya göre sınır kutusu çıkarmak için dış noktalar ve alan (raster px). */
export interface Part { xs: Float64Array; ys: Float64Array; area: number }

export interface Template {
  file: string;
  pyramid: Pyramid;
  /** parts[0] bütün görünen alan; sonrakiler (varsa) ayrı duran büyük parçalar. */
  parts: Part[];
  /** Görünen alanın raster px sınır kutusu. */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** Çizimin çevresindeki dar halkayı da kapsayan düşük çözünürlüklü maske. */
  near: { level: number; w: number; h: number; data: Uint8Array };
}

const NEAR_SIZE = 160;

interface Group { on: Uint8Array; area: number; x0: number; y0: number; x1: number; y1: number }

/** Aralarındaki boşluk 2·join pikseli geçmeyen parçaların grupları, büyükten küçüğe. */
function groups(on: Uint8Array, w: number, h: number, join: number): Group[] {
  if (join >= Math.max(w, h)) {
    const g: Group = { on, area: 0, x0: w, y0: h, x1: -1, y1: -1 };
    for (let i = 0; i < on.length; i++) if (on[i]) { const x = i % w, y = (i / w) | 0; g.area++; g.x0 = Math.min(g.x0, x); g.x1 = Math.max(g.x1, x); g.y0 = Math.min(g.y0, y); g.y1 = Math.max(g.y1, y); }
    return [g];
  }
  const { labels, areas } = labelComponents(dilateSquare({ width: w, height: h, data: on }, join));
  const out: Group[] = areas.map(() => ({ on: new Uint8Array(0), area: 0, x0: w, y0: h, x1: -1, y1: -1 }));
  for (let i = 0; i < on.length; i++) {
    if (!on[i]) continue;
    const g = out[labels[i]], x = i % w, y = (i / w) | 0;
    if (!g.area) g.on = new Uint8Array(on.length);
    g.on[i] = 1; g.area++; g.x0 = Math.min(g.x0, x); g.x1 = Math.max(g.x1, x); g.y0 = Math.min(g.y0, y); g.y1 = Math.max(g.y1, y);
  }
  return out.filter((g) => g.area).sort((a, b) => b.area - a.area);
}

export function prepareTemplate(file: string, raster: Raster): Template | null {
  const pyramid = buildPyramid(raster);
  const level = Math.max(0, pyramid.levels.findIndex((l) => Math.max(l.w, l.h) <= NEAR_SIZE));
  const { w, h, data } = pyramid.levels[level], k = 2 ** level;
  const on = new Uint8Array(w * h);
  for (let i = 0; i < on.length; i++) on[i] = data[i * 4 + 3] >= 110 ? 1 : 0;
  const whole = groups(on, w, h, 0);
  if (!whole.length) return null;
  const outline = (g: Group): Part => {
    const xs: number[] = [], ys: number[] = [];
    for (let y = g.y0; y <= g.y1; y++) {
      let a = -1, b = -1;
      for (let x = g.x0; x <= g.x1; x++) if (g.on[y * w + x]) { if (a < 0) a = x; b = x; }
      if (a < 0) continue;
      xs.push(a * k, (b + 1) * k, a * k, (b + 1) * k); ys.push(y * k, y * k, (y + 1) * k, (y + 1) * k);
    }
    return { xs: Float64Array.from(xs), ys: Float64Array.from(ys), area: g.area * k * k };
  };
  // Kaçak lekeler (en büyük parçanın %1'inden küçük) bütünün sınırını büyütmesin.
  const kept = new Uint8Array(w * h);
  for (const g of whole) if (g.area >= 0.01 * whole[0].area) for (let i = 0; i < kept.length; i++) if (g.on[i]) kept[i] = 1;
  const all = groups(kept, w, h, Math.max(w, h))[0], seen = new Set<string>(), parts: Part[] = [];
  // Tasarımdaki adalar yakın parçaları birleştirir (harfler → kelime); ne kadarını, ölçek bilinmeden belli değil.
  for (const g of [all, ...[0, 1, 2, 4].flatMap((join) => groups(kept, w, h, join).slice(0, 4))]) {
    const key = [g.x0, g.y0, g.x1, g.y1].join();
    if (seen.has(key) || g.area < 0.08 * all.area) continue;
    seen.add(key); parts.push(outline(g));
  }
  const box = { x0: Math.min(...parts[0].xs), y0: Math.min(...parts[0].ys), x1: Math.max(...parts[0].xs), y1: Math.max(...parts[0].ys) };
  // Halka: uzun kenarın ~%5'i kadar genişletme (kenardan taşabilsin diye payla)
  const ring = Math.max(2, Math.round(0.05 * Math.max(box.x1 - box.x0, box.y1 - box.y0) / k));
  const nw = w + 2 * ring, nh = h + 2 * ring, near = new Uint8Array(nw * nh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] < 8) continue;
    for (let yy = y; yy <= y + 2 * ring; yy++) near.fill(1, yy * nw + x, yy * nw + x + 2 * ring + 1);
  }
  return { file, pyramid, parts, box, near: { level, w: nw, h: nh, data: near } };
}

/** Sticker'ın tasarımdaki uzun kenarı (px). */
export const placedSize = (t: Template, pl: Placement) => pl.s * Math.max(t.box.x1 - t.box.x0, t.box.y1 - t.box.y0);

interface Frame { L: number; l: number; x0: number; y0: number; x1: number; y1: number }

/** Ölçüm penceresi: sticker'ın uzun kenarı en çok `size` örnek olacak tasarım düzeyi ve ona denk sticker düzeyi. */
function frameFor(target: Pyramid, t: Template, pl: Placement, size: number): Frame {
  const long = placedSize(t, pl);
  const L = Math.min(target.levels.length - 1, Math.max(0, Math.ceil(Math.log2(long / size))));
  // Çift doğrusal örnekleme de bulandırır; örnek aralığı ≈1.7 düzey pikseliyken bulanıklık tasarımınkine denk düşer.
  const l = Math.min(t.pyramid.levels.length - 1, Math.max(0, Math.round(Math.log2(2 ** L / pl.s / 1.73))));
  const c = Math.cos(pl.angle), sn = Math.sin(pl.angle), b = t.box, ring = 0.06 * (long / pl.s);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const u of [b.x0 - ring, b.x1 + ring]) for (const v of [b.y0 - ring, b.y1 + ring]) {
    const du = (u - t.pyramid.width / 2) * pl.s, dv = (v - t.pyramid.height / 2) * pl.s;
    const x = pl.cx + c * du - sn * dv, y = pl.cy + sn * du + c * dv;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const k = 2 ** L, T = target.levels[L];
  return { L, l, x0: Math.max(0, Math.floor(x0 / k)), y0: Math.max(0, Math.floor(y0 / k)), x1: Math.min(T.w, Math.ceil(x1 / k)), y1: Math.min(T.h, Math.ceil(y1 / k)) };
}

/** Tek kanallı farkın üst sınırı: örtüşme ve düzeltme gibi yerel uyuşmazlıklar sonucu ele geçirmesin. */
const CLIP = 90;

export interface Fit { pl: Placement; gain: number }

/**
 * Tasarım (D) ile arka plan (B) arasındaki farkın ne kadarını bu yerleşim açıklıyor: 1 = tamamını, 0 = hiçbirini.
 * Çizimin çevresindeki halka da sayılır; büyük bir çizimin içine rastgele oturan küçük çizim puan alamaz.
 * `accum` verilirse Gauss–Newton denklemlerini de biriktirir ve sağlam maliyeti döner.
 */
function measure(D: Pyramid, B: Pyramid, t: Template, pl: Placement, f: Frame, accum?: { A: Float64Array; g: Float64Array; sigma: number }): { gain: number; cost: number } {
  const k = 2 ** f.L, km = 2 ** f.l, d = D.levels[f.L], b = B.levels[f.L], s = t.pyramid.levels[f.l], S = s.data;
  const c = Math.cos(pl.angle) / pl.s, sn = Math.sin(pl.angle) / pl.s, hw = t.pyramid.width / 2, hh = t.pyramid.height / 2;
  const near = t.near, kn = 2 ** near.level, ring = (near.w - t.pyramid.levels[near.level].w) / 2;
  const R = placedSize(t, pl) / 2;
  let left = 0, total = 0, cost = 0, count = 0;
  const J = [0, 0, 0, 0], r = [0, 0, 0, 0];
  for (let y = f.y0; y < f.y1; y++) {
    const dy = (y + 0.5) * k - pl.cy;
    for (let x = f.x0; x < f.x1; x++) {
      const dx = (x + 0.5) * k - pl.cx;
      const u = c * dx + sn * dy + hw, v = -sn * dx + c * dy + hh;
      const nx = Math.floor(u / kn) + ring, ny = Math.floor(v / kn) + ring;
      if (nx < 0 || ny < 0 || nx >= near.w || ny >= near.h || !near.data[ny * near.w + nx]) continue;
      const o = (y * d.w + x) * 4;
      const fu = u / km - 0.5, fv = v / km - 0.5, iu = Math.floor(fu), iv = Math.floor(fv), wx = fu - iu, wy = fv - iv;
      const in00 = iu >= 0 && iv >= 0 && iu < s.w && iv < s.h ? (iv * s.w + iu) * 4 : -1;
      const in10 = iu + 1 >= 0 && iv >= 0 && iu + 1 < s.w && iv < s.h ? (iv * s.w + iu + 1) * 4 : -1;
      const in01 = iu >= 0 && iv + 1 >= 0 && iu < s.w && iv + 1 < s.h ? ((iv + 1) * s.w + iu) * 4 : -1;
      const in11 = iu + 1 >= 0 && iv + 1 >= 0 && iu + 1 < s.w && iv + 1 < s.h ? ((iv + 1) * s.w + iu + 1) * 4 : -1;
      const a00 = in00 < 0 ? 0 : S[in00 + 3], a10 = in10 < 0 ? 0 : S[in10 + 3], a01 = in01 < 0 ? 0 : S[in01 + 3], a11 = in11 < 0 ? 0 : S[in11 + 3];
      const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
      const alpha = (a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11) / 255;
      let e = 0, base = 0;
      for (let ch = 0; ch < 4; ch++) {
        const p = (in00 < 0 ? 0 : S[in00 + ch]) * w00 + (in10 < 0 ? 0 : S[in10 + ch]) * w10 + (in01 < 0 ? 0 : S[in01 + ch]) * w01 + (in11 < 0 ? 0 : S[in11 + ch]) * w11;
        r[ch] = p + (1 - alpha) * b.data[o + ch] - d.data[o + ch];
        e = Math.max(e, Math.abs(r[ch])); base = Math.max(base, Math.abs(b.data[o + ch] - d.data[o + ch]));
      }
      // Çizimin dışında kalan fark ağır sayılır: düz renkli küçük bir çizim, aynı renkli büyüğünün içine de "uyar".
      left += Math.min(CLIP, e) * (alpha < 0.02 ? 3 : 1); total += Math.min(CLIP, base); count++;
      if (!accum) continue;
      const q = 1 + (e / accum.sigma) ** 2, w = 1 / (q * q);
      cost += (accum.sigma ** 2) * (1 - 1 / q);
      if (!(a00 || a10 || a01 || a11)) continue;
      // ∂u/∂(cx, cy, R·ln s, R·θ); u sticker raster pikseli
      const qx = u - hw, qy = v - hh;
      const ux = -c, vx = sn, uy = -sn, vy = -c, us = -qx / R, vs = -qy / R, ua = qy / R, va = -qx / R;
      for (let ch = 0; ch < 4; ch++) {
        const p00 = in00 < 0 ? 0 : S[in00 + ch], p10 = in10 < 0 ? 0 : S[in10 + ch], p01 = in01 < 0 ? 0 : S[in01 + ch], p11 = in11 < 0 ? 0 : S[in11 + ch];
        const bg = b.data[o + ch] / 255;
        const gu = (((p10 - a10 * bg) - (p00 - a00 * bg)) * (1 - wy) + ((p11 - a11 * bg) - (p01 - a01 * bg)) * wy) / km;
        const gv = (((p01 - a01 * bg) - (p00 - a00 * bg)) * (1 - wx) + ((p11 - a11 * bg) - (p10 - a10 * bg)) * wx) / km;
        J[0] = gu * ux + gv * vx; J[1] = gu * uy + gv * vy; J[2] = gu * us + gv * vs; J[3] = gu * ua + gv * va;
        for (let i = 0; i < 4; i++) {
          accum.g[i] += w * J[i] * r[ch];
          for (let j = 0; j <= i; j++) accum.A[i * 4 + j] += w * J[i] * J[j];
        }
      }
    }
  }
  // Fark yoksa kanıt da yok: boş zemine oturan aynı renkli çizim eşleşme sayılmaz.
  return { gain: count && total > 2.5 * count ? 1 - left / total : 0, cost: count ? cost / count : Infinity };
}

export function gainAt(D: Pyramid, B: Pyramid, t: Template, pl: Placement, size: number): number {
  return measure(D, B, t, pl, frameFor(D, t, pl, size)).gain;
}

function solve4(A: Float64Array, g: Float64Array, lambda: number): number[] | null {
  const m = Array.from({ length: 4 }, (_, i) => Array.from({ length: 5 }, (_, j) => (j === 4 ? -g[i] : (i >= j ? A[i * 4 + j] : A[j * 4 + i]) * (i === j ? 1 + lambda : 1))));
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
    if (Math.abs(m[p][i]) < 1e-9) return null;
    [m[i], m[p]] = [m[p], m[i]];
    for (let r = 0; r < 4; r++) if (r !== i) { const q = m[r][i] / m[i][i]; for (let k = i; k < 5; k++) m[r][k] -= q * m[i][k]; }
  }
  return m.map((r, i) => r[4] / r[i]);
}

/** Alt piksel oturtma: konum, ölçek ve açı üzerinde kabadan inceye sağlam Gauss–Newton. */
export function register(D: Pyramid, B: Pyramid, t: Template, start: Placement, sizes: number[] = [48, 96, 192], sigmas: number[] = [70, 45, 30]): Fit {
  let pl = start, size = sizes[0];
  for (const [n, sz] of sizes.entries()) {
    size = sz;
    const f = frameFor(D, t, pl, sz), sigma = sigmas[Math.min(n, sigmas.length - 1)], px = 2 ** f.L;
    let lambda = 1e-3;
    let acc = { A: new Float64Array(16), g: new Float64Array(4), sigma };
    let cur = measure(D, B, t, pl, f, acc);
    for (let it = 0; it < 14; it++) {
      const step = solve4(acc.A, acc.g, lambda);
      if (!step) break;
      const R = placedSize(t, pl) / 2;
      // Tek adımda birkaç örnekten fazla sıçrama: doğrusal yaklaşım o kadar uzakta geçerli değil.
      const big = Math.max(...step.map(Math.abs)), k = Math.min(1, (3 * px) / big);
      const cand: Placement = { cx: pl.cx + k * step[0], cy: pl.cy + k * step[1], s: pl.s * Math.exp((k * step[2]) / R), angle: pl.angle + (k * step[3]) / R };
      const next = { A: new Float64Array(16), g: new Float64Array(4), sigma };
      const m = measure(D, B, t, cand, f, next);
      if (m.cost < cur.cost) {
        const small = big < 0.01 * px;
        pl = cand; cur = m; acc = next; lambda = Math.max(1e-6, lambda / 8);
        if (small) break;
      } else {
        lambda = Math.max(1e-3, lambda) * 10;
        if (lambda > 1e3 || big < 0.01 * px) break;
      }
    }
  }
  return { pl, gain: gainAt(D, B, t, pl, size) };
}

/** Yerleşimi arka plana işler: sonraki aramalar bu çizimi zemin sayar. Değişen tasarım px kutusunu döner. */
export function paintInto(B: Pyramid, t: Template, pl: Placement): { x0: number; y0: number; x1: number; y1: number } {
  const f = frameFor(B, t, pl, Infinity), base = B.levels[0];
  const l = Math.min(t.pyramid.levels.length - 1, Math.max(0, Math.round(Math.log2(1 / pl.s)))), km = 2 ** l, s = t.pyramid.levels[l], S = s.data;
  const c = Math.cos(pl.angle) / pl.s, sn = Math.sin(pl.angle) / pl.s, hw = t.pyramid.width / 2, hh = t.pyramid.height / 2;
  for (let y = f.y0; y < f.y1; y++) for (let x = f.x0; x < f.x1; x++) {
    const dx = x + 0.5 - pl.cx, dy = y + 0.5 - pl.cy;
    const fu = (c * dx + sn * dy + hw) / km - 0.5, fv = (-sn * dx + c * dy + hh) / km - 0.5, iu = Math.floor(fu), iv = Math.floor(fv), wx = fu - iu, wy = fv - iv;
    let p0 = 0, p1 = 0, p2 = 0, a = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const uu = iu + i, vv = iv + j;
      if (uu < 0 || vv < 0 || uu >= s.w || vv >= s.h) continue;
      const w = (i ? wx : 1 - wx) * (j ? wy : 1 - wy), o = (vv * s.w + uu) * 4;
      p0 += S[o] * w; p1 += S[o + 1] * w; p2 += S[o + 2] * w; a += S[o + 3] * w;
    }
    if (!a) continue;
    const o = (y * base.w + x) * 4, k = 1 - a / 255;
    base.data[o] = p0 + k * base.data[o]; base.data[o + 1] = p1 + k * base.data[o + 1]; base.data[o + 2] = p2 + k * base.data[o + 2]; base.data[o + 3] = a + k * base.data[o + 3];
  }
  let { x0, y0, x1, y1 } = f;
  for (let i = 1; i < B.levels.length; i++) {
    x0 >>= 1; y0 >>= 1; x1 = (x1 >> 1) + 1; y1 = (y1 >> 1) + 1;
    half(B.levels[i - 1], x0, y0, x1, y1, B.levels[i]);
  }
  return { x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1 };
}

/** Çizimin (halkasız) örttüğü yer mi? Tasarım px merkezinde sorulur. */
export function covers(t: Template, pl: Placement, x: number, y: number, minAlpha = 1): boolean {
  const c = Math.cos(pl.angle) / pl.s, sn = Math.sin(pl.angle) / pl.s, dx = x - pl.cx, dy = y - pl.cy;
  const l = Math.min(t.pyramid.levels.length - 1, Math.max(0, Math.round(Math.log2(1 / pl.s)))), km = 2 ** l, s = t.pyramid.levels[l];
  const u = Math.floor((c * dx + sn * dy + t.pyramid.width / 2) / km), v = Math.floor((-sn * dx + c * dy + t.pyramid.height / 2) / km);
  return u >= 0 && v >= 0 && u < s.w && v < s.h && s.data[(v * s.w + u) * 4 + 3] >= minAlpha;
}

const stepAt = (d: Uint8Array, a: number, b: number) => Math.max(Math.abs(d[a] - d[b]), Math.abs(d[a + 1] - d[b + 1]), Math.abs(d[a + 2] - d[b + 2]));

/** (w+1)×(h+1) birikimli toplam: bir penceredeki toplam renk geçişi dört okumayla bulunur. */
function edgeSums(p: Pyramid, L: number): Float64Array {
  const cache = (p.edges ??= []);
  if (cache[L]) return cache[L];
  const { w, h, data } = p.levels[L], sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      row += (x + 1 < w ? stepAt(data, o, o + 4) : 0) + (y + 1 < h ? stepAt(data, o, o + w * 4) : 0);
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row;
    }
  }
  return (cache[L] = sum);
}

/** Çizimin kendi içindeki renk geçişi + silüetinin (zeminden en az biraz ayrışan) kenarı. */
function ownEdges(S: Level): number {
  let sum = 0;
  for (let y = 0; y + 1 < S.h; y++) for (let x = 0; x + 1 < S.w; x++) {
    const o = (y * S.w + x) * 4, on = S.data[o + 3] >= 245;
    for (const q of [o + 4, o + S.w * 4]) {
      const other = S.data[q + 3] >= 245;
      if (on && other) sum += stepAt(S.data, o, q); else if (on !== other) sum += 15;
    }
  }
  return sum;
}

/** Kaba taramada örnek başına izin verilen ortalama renk farkı: açı ve ölçek henüz yaklaşık. */
const MAX_SCAN_ERROR = 40;

export interface ScanArea { x0: number; y0: number; x1: number; y1: number }

/**
 * Şekli bilinmeyen bir alanda (birleşik adalar, arka plan) kaba tarama: ölçek × açı × konum.
 * Örnekler tek tek karşılaştırılır, eldeki en iyilerden kötüye giden konum hemen bırakılır.
 */
export function scan(D: Pyramid, t: Template, area: ScanArea, scales: number[], angleStepDeg: number, keep = 3): Placement[] {
  const all: { pl: Placement; err: number }[] = [];
  const long = Math.max(t.box.x1 - t.box.x0, t.box.y1 - t.box.y0), GRID = 11, cells = GRID * GRID;
  for (const s of scales) {
    // Her ölçekten ayrı aday: düz renkli çizimin küçüğü, büyüğünün içinde her yere kusursuz uyar.
    const best: { pl: Placement; err: number }[] = [];
    let worst = MAX_SCAN_ERROR; // eldeki en kötü adayın hatası; ondan kötüsü listeye giremez
    const L = Math.min(D.levels.length - 1, Math.max(0, Math.floor(Math.log2((s * long) / 16)))), k = 2 ** L, d = D.levels[L], data = d.data;
    const l = Math.min(t.pyramid.levels.length - 1, Math.max(0, Math.round(Math.log2(k / s)))), km = 2 ** l, S = t.pyramid.levels[l];
    // Çizimin içinden düzgün aralıklı opak örnekler, karışık sırayla: uyumsuz konum birkaç örnekte elenir.
    const us: number[] = [], vs: number[] = [], rgb: number[] = [];
    for (let i = 0; i < cells; i++) {
      const c = (i * 73) % cells, gu = ((c % GRID) + 0.5) / GRID, gv = (((c / GRID) | 0) + 0.5) / GRID;
      const iu = Math.min(S.w - 1, Math.floor((t.box.x0 + gu * (t.box.x1 - t.box.x0)) / km)), iv = Math.min(S.h - 1, Math.floor((t.box.y0 + gv * (t.box.y1 - t.box.y0)) / km));
      const o = (iv * S.w + iu) * 4;
      if (S.data[o + 3] < 245) continue;
      us.push(((iu + 0.5) * km - t.pyramid.width / 2) * (s / k)); vs.push(((iv + 0.5) * km - t.pyramid.height / 2) * (s / k));
      rgb.push(S.data[o], S.data[o + 1], S.data[o + 2]);
    }
    const n = us.length;
    if (n < 10) continue;
    // Silüetin hemen dışı: 24 yönde kenar rengi ve bir buçuk piksel dışındaki nokta.
    const ring: { u: number; v: number; o: number }[] = [], mid = { u: (t.box.x0 + t.box.x1) / 2 / km, v: (t.box.y0 + t.box.y1) / 2 / km };
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI) / 12, ca = Math.cos(a), sa = Math.sin(a);
      for (let r = Math.hypot(S.w, S.h); r > 1; r -= 0.5) {
        const iu = Math.floor(mid.u + ca * r), iv = Math.floor(mid.v + sa * r);
        if (iu < 0 || iv < 0 || iu >= S.w || iv >= S.h || S.data[(iv * S.w + iu) * 4 + 3] < 245) continue;
        const out = r + (2 * k) / (s * km);
        ring.push({ u: ((mid.u + ca * out) * km - t.pyramid.width / 2) * (s / k), v: ((mid.v + sa * out) * km - t.pyramid.height / 2) * (s / k), o: (iv * S.w + iu) * 4 });
        break;
      }
    }
    const edges = edgeSums(D, L), needed = 0.4 * ownEdges(S) * ((km * s) / k), reach = Math.ceil((0.6 * s * long) / k), wide = d.w + 1;
    const x0 = Math.max(0, Math.floor(area.x0 / k)), y0 = Math.max(0, Math.floor(area.y0 / k));
    const x1 = Math.min(d.w - 1, Math.floor(area.x1 / k)), y1 = Math.min(d.h - 1, Math.floor(area.y1 / k));
    const spots: number[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const l0 = Math.max(0, x - reach), l1 = Math.min(d.w, x + reach + 1), t0 = Math.max(0, y - reach) * wide, t1 = Math.min(d.h, y + reach + 1) * wide;
      if (edges[t1 + l1] - edges[t0 + l1] - edges[t1 + l0] + edges[t0 + l0] >= needed) spots.push(x, y);
    }
    const ox = new Int32Array(n), oy = new Int32Array(n), step = new Int32Array(n), color = Int32Array.from(rgb);
    for (let deg = 0; deg < 360; deg += angleStepDeg) {
      const angle = (deg * Math.PI) / 180, c = Math.cos(angle), sn = Math.sin(angle);
      let left = 0, right = 0, up = 0, down = 0;
      for (let i = 0; i < n; i++) {
        ox[i] = Math.floor(0.5 + c * us[i] - sn * vs[i]); oy[i] = Math.floor(0.5 + sn * us[i] + c * vs[i]); step[i] = (oy[i] * d.w + ox[i]) * 4;
        left = Math.min(left, ox[i]); right = Math.max(right, ox[i]); up = Math.min(up, oy[i]); down = Math.max(down, oy[i]);
      }
      for (let p = 0; p < spots.length; p += 2) {
        const x = spots[p], y = spots[p + 1];
        const free = x + left >= 0 && x + right < d.w && y + up >= 0 && y + down < d.h, at = (y * d.w + x) * 4;
        let sum = 0, i = 0;
        for (; i < n; i++) {
          let e = CLIP;
          if (free || (x + ox[i] >= 0 && x + ox[i] < d.w && y + oy[i] >= 0 && y + oy[i] < d.h)) {
            const o = at + step[i], q = i * 3;
            const er = Math.abs(data[o] - color[q]), eg = Math.abs(data[o + 1] - color[q + 1]), eb = Math.abs(data[o + 2] - color[q + 2]);
            e = er > eg ? (er > eb ? er : eb) : eg > eb ? eg : eb;
            if (e > CLIP) e = CLIP;
          }
          sum += e;
          if (sum > worst * (i + 7)) break;
        }
        if (i < n || sum > worst * n) continue;
        // Çevresiyle aynı renkte duran aday büyük olasılıkla daha büyük düz bir alanın içindedir.
        let blend = 0;
        for (const q of ring) {
          const px = Math.floor(x + 0.5 + c * q.u - sn * q.v), py = Math.floor(y + 0.5 + sn * q.u + c * q.v);
          if (px < 0 || py < 0 || px >= d.w || py >= d.h) continue;
          const o = (py * d.w + px) * 4;
          blend += Math.max(0, 40 - Math.max(Math.abs(data[o] - S.data[q.o]), Math.abs(data[o + 1] - S.data[q.o + 1]), Math.abs(data[o + 2] - S.data[q.o + 2])));
        }
        const err = sum / n + (0.5 * blend) / Math.max(1, ring.length), pl = { cx: (x + 0.5) * k, cy: (y + 0.5) * k, s, angle };
        // Aynı yerin komşuları listeyi doldurmasın.
        const twin = best.findIndex((q) => Math.hypot(q.pl.cx - pl.cx, q.pl.cy - pl.cy) < 0.25 * s * long);
        if (twin >= 0) { if (err < best[twin].err) best[twin] = { pl, err }; } else best.push({ pl, err });
        if (best.length > keep) { best.sort((p, q) => p.err - q.err); best.length = keep; worst = Math.min(worst, best[keep - 1].err); }
      }
    }
    all.push(...best);
  }
  return all.sort((p, q) => p.err - q.err).map((b) => b.pl);
}

/** Çizimin çevresindeki halkanın baskın rengi (arka plandaki kopyayı ölçerken zemin yerine geçer). */
export function ringColor(D: Pyramid, t: Template, pl: Placement): [number, number, number, number] {
  const f = frameFor(D, t, pl, 64), k = 2 ** f.L, d = D.levels[f.L], near = t.near, kn = 2 ** near.level;
  const ring = (near.w - t.pyramid.levels[near.level].w) / 2, c = Math.cos(pl.angle) / pl.s, sn = Math.sin(pl.angle) / pl.s;
  const values: number[][] = [[], [], [], []];
  for (let y = f.y0; y < f.y1; y++) for (let x = f.x0; x < f.x1; x++) {
    const dx = (x + 0.5) * k - pl.cx, dy = (y + 0.5) * k - pl.cy;
    const nx = Math.floor((c * dx + sn * dy + t.pyramid.width / 2) / kn) + ring, ny = Math.floor((-sn * dx + c * dy + t.pyramid.height / 2) / kn) + ring;
    if (nx < 0 || ny < 0 || nx >= near.w || ny >= near.h || !near.data[ny * near.w + nx]) continue;
    if (covers(t, pl, (x + 0.5) * k, (y + 0.5) * k)) continue;
    for (let ch = 0; ch < 4; ch++) values[ch].push(d.data[(y * d.w + x) * 4 + ch]);
  }
  return values.map((v) => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 255)) as [number, number, number, number];
}

/** Yerleşimin çevresini her düzeyde tek renge boyar. */
export function fillAround(p: Pyramid, t: Template, pl: Placement, color: readonly number[]): void {
  const r = 0.9 * placedSize(t, pl) + 8, ox = pl.cx, oy = pl.cy;
  for (const [i, l] of p.levels.entries()) {
    const k = 2 ** i;
    const x0 = Math.max(0, Math.floor((ox - r) / k)), x1 = Math.min(l.w, Math.ceil((ox + r) / k)), y0 = Math.max(0, Math.floor((oy - r) / k)), y1 = Math.min(l.h, Math.ceil((oy + r) / k));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) l.data.set(color, (y * l.w + x) * 4);
  }
}
