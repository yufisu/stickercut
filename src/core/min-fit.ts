/**
 * En az noktalı kesim çizgisi: kapalı konturu, sapması `tolerance`ı ve eğrilik yarıçapı `minRadius`u aşmayan
 * en az sayıda G1 kübikle çizer. Kesim makinesi çok noktalı yolda sapıtıp kâğıdı deldiği için sayı önemlidir.
 *
 * 1. Kontur üstündeki aday noktalar arasında her aralığa tek kübik uydurulur; dinamik programlama en az parçayı seçer.
 * 2. Noktaların yeri, yönü ve tutamaçları birlikte iyileştirilir (Levenberg–Marquardt); böylece çizgi toleransın iki yanını da kullanır.
 * 3. Noktalar tek tek silinip yeniden uydurulur; hiçbiri silinemeyince durulur.
 *
 * Birim milimetredir. Kontur saat yönünde (y aşağı) ve yaklaşık eşit aralıklı olmalı.
 */
import type { Coord, Pt } from './geometry';
import { selfIntersects } from './spline';

export interface MinFitOptions { tolerance: number; minRadius: number }
export interface MinFit { path: Pt[]; /** Kontura en büyük uzaklık (iki yönde). */ error: number; minRadius: number }

/** Nokta başına 5 değişken: x, y, yön (radyan), ln(gelen tutamaç), ln(giden tutamaç). */
type Nodes = Float64Array;
const DIM = 5, SCALE = [0.1, 0.1, 0.05, 0.1, 0.1];
/** Kapalı pürüzsüz bir yolun makul alt sınırı (daire üç noktayla 0.02 mm'nin altında sapar). */
const MIN_NODES = 3;
/** Eğri başına örnek (izdüşüm için); tutamaç oranlarının sınırları (kiriş boyuna göre). */
const DENSE = 20, HANDLE_MIN = 0.12, HANDLE_MAX = 0.95, HANDLE_WEIGHT = 10, BALANCE_WEIGHT = 0.05;
/** İyileştirmede hedeflenen yarıçap, kabul sınırından biraz geniş. */
const RADIUS_TARGET = 1.7, CURVE_SAMPLES = 16, CURVE_WEIGHT = 0.7;

interface Contour { n: number; x: Float64Array; y: Float64Array; tx: Float64Array; ty: Float64Array; spacing: number }

function toContour(pts: Coord[]): Contour {
  const n = pts.length, x = Float64Array.from(pts, (p) => p.x), y = Float64Array.from(pts, (p) => p.y);
  let length = 0;
  for (let i = 0; i < n; i++) length += Math.hypot(x[(i + 1) % n] - x[i], y[(i + 1) % n] - y[i]);
  const spacing = length / n, reach = Math.max(1, Math.min(Math.floor(n / 8), Math.round(0.35 / spacing)));
  const tx = new Float64Array(n), ty = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let dx = 0, dy = 0;
    for (let k = 1; k <= reach; k++) { dx += x[(i + k) % n] - x[(i - k + n) % n]; dy += y[(i + k) % n] - y[(i - k + n) % n]; }
    const l = Math.hypot(dx, dy) || 1;
    tx[i] = dx / l; ty[i] = dy / l;
  }
  return { n, x, y, tx, ty, spacing };
}

// ---------- 1. Aralık kübikleri ve dinamik programlama ----------

interface Spans { nodes: Int32Array; most: number; error: Float64Array; h0: Float64Array; h1: Float64Array }

const SPAN = 18, spanX = new Float64Array(SPAN), spanY = new Float64Array(SPAN), spanU = new Float64Array(SPAN);

/**
 * Konturun a'dan başlayan `span` örneklik parçasına, uçları (x0,y0)/(x3,y3) ve uç yönleri sabit en küçük kareler kübiği.
 * Sonuç: [sapma, giden tutamaç, gelen tutamaç].
 */
function fitSpan(c: Contour, a: number, span: number, x0: number, y0: number, t0x: number, t0y: number, x3: number, y3: number, t1x: number, t1y: number, out: Float64Array): void {
  const K = SPAN, X = spanX, Y = spanY, U = spanU, L = span * c.spacing;
  for (let k = 0; k < K; k++) { const q = (a + Math.round((k * span) / (K - 1))) % c.n; X[k] = c.x[q]; Y[k] = c.y[q]; U[k] = k / (K - 1); }
  let best = Infinity;
  for (let it = 0; it < 5; it++) {
    let c00 = 1e-9, c01 = 0, c11 = 1e-9, r0 = 0, r1 = 0;
    for (let k = 1; k < K - 1; k++) {
      const u = U[k], v = 1 - u, b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u;
      const rx = X[k] - x0 * (b0 + b1) - x3 * (b2 + b3), ry = Y[k] - y0 * (b0 + b1) - y3 * (b2 + b3);
      c00 += b1 * b1; c11 += b2 * b2; c01 += b1 * b2 * (t0x * t1x + t0y * t1y);
      r0 += b1 * (t0x * rx + t0y * ry); r1 += b2 * (t1x * rx + t1y * ry);
    }
    const det = c00 * c11 - c01 * c01 + 1e-12;
    const ha = Math.min(1.1 * L, Math.max(0.08 * L, (r0 * c11 - r1 * c01) / det)), hb = Math.min(1.1 * L, Math.max(0.08 * L, (c00 * r1 - c01 * r0) / det));
    const x1 = x0 + t0x * ha, y1 = y0 + t0y * ha, x2 = x3 + t1x * hb, y2 = y3 + t1y * hb;
    let worst = 0;
    for (let k = 1; k < K - 1; k++) {
      const u = U[k], v = 1 - u;
      const ex = v * v * v * x0 + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * x3 - X[k], ey = v * v * v * y0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * y3 - Y[k];
      const dx = 3 * (v * v * (x1 - x0) + 2 * v * u * (x2 - x1) + u * u * (x3 - x2)), dy = 3 * (v * v * (y1 - y0) + 2 * v * u * (y2 - y1) + u * u * (y3 - y2));
      const sx = 6 * (v * (x2 - 2 * x1 + x0) + u * (x3 - 2 * x2 + x1)), sy = 6 * (v * (y2 - 2 * y1 + y0) + u * (y3 - 2 * y2 + y1));
      worst = Math.max(worst, ex * ex + ey * ey);
      const den = dx * dx + dy * dy + ex * sx + ey * sy;
      if (Math.abs(den) > 1e-9) U[k] = Math.min(1, Math.max(U[k - 1], u - Math.max(-0.1, Math.min(0.1, (ex * dx + ey * dy) / den))));
    }
    if (worst < best) { best = worst; out[1] = ha; out[2] = hb; }
  }
  out[0] = Math.sqrt(best);
}

/** Aday noktalar arasındaki her aralığa bir kübik; hata `limit`i belirgin aşınca o başlangıç bırakılır. */
function fitSpans(c: Contour, limit: number): Spans {
  const M = Math.min(c.n, Math.max(40, Math.min(150, Math.round((c.n * c.spacing) / 0.6)))), most = Math.floor(M / 2);
  const nodes = Int32Array.from({ length: M }, (_, i) => Math.round((i * c.n) / M));
  const error = new Float64Array(M * (most + 1)).fill(Infinity), h0 = new Float64Array(M * (most + 1)), h1 = new Float64Array(M * (most + 1)), r = new Float64Array(3);
  for (let i = 0; i < M; i++) {
    let misses = 0;
    for (let j = 1; j <= most && misses < 4; j++) {
      const a = nodes[i], b = nodes[(i + j) % M], at = i * (most + 1) + j;
      fitSpan(c, a, (b - a + c.n) % c.n || c.n, c.x[a], c.y[a], c.tx[a], c.ty[a], c.x[b], c.y[b], -c.tx[b], -c.ty[b], r);
      error[at] = r[0]; h0[at] = r[1]; h1[at] = r[2];
      misses = r[0] > 1.5 * limit ? misses + 1 : 0;
    }
  }
  return { nodes, most, error, h0, h1 };
}

/** `tol` içinde kalan en az aralıkla kapalı yol; eşitlikte sapması küçük olan. */
function shortestLoop(c: Contour, s: Spans, tol: number): Nodes | null {
  const M = s.nodes.length, W = s.most + 1;
  let first = M;
  for (let i = 0; i < M; i++) {
    let far = 0;
    for (let j = s.most; j > 0; j--) if (s.error[i * W + j] <= tol) { far = j; break; }
    if (!far) return null;
    first = Math.min(first, far);
  }
  let best = Infinity, from = 0, chain: number[] = [];
  const cost = new Float64Array(M + 1), prev = new Int32Array(M + 1);
  // En kısa menzilli noktanın menzili içinden bir nokta her çözümde bulunur; bütün başlangıçları denemek yeter.
  for (let start = 0; start <= first; start++) {
    cost.fill(Infinity); cost[0] = 0;
    for (let v = 0; v < M; v++) {
      if (!(cost[v] < best)) continue;
      const row = ((start + v) % M) * W;
      for (let j = 1; j <= Math.min(s.most, M - v); j++) {
        const e = s.error[row + j];
        if (e > tol) continue;
        const q = cost[v] + 1 + 0.02 * (e / tol) ** 2;
        if (q < cost[v + j]) { cost[v + j] = q; prev[v + j] = v; }
      }
    }
    if (cost[M] >= best) continue;
    best = cost[M]; from = start; chain = [];
    for (let v = M; v > 0; v = prev[v]) chain.push(prev[v]);
    chain.reverse();
  }
  if (best === Infinity) return null;
  const n = chain.length, V = new Float64Array(n * DIM);
  for (let k = 0; k < n; k++) {
    const a = (from + chain[k]) % M, before = (k + n - 1) % n;
    const out = a * W + ((k + 1 < n ? chain[k + 1] : M) - chain[k]), into = ((from + chain[before]) % M) * W + ((before + 1 < n ? chain[before + 1] : M) - chain[before]);
    const q = s.nodes[a];
    V.set([c.x[q], c.y[q], Math.atan2(c.ty[q], c.tx[q]), Math.log(s.h1[into]), Math.log(s.h0[out])], k * DIM);
  }
  return V;
}

// ---------- 2. Birlikte iyileştirme ----------

/** Parça başına 8 sayı: p0, c1, c2, p3. */
function controls(V: Nodes, out = new Float64Array((V.length / DIM) * 8)): Float64Array {
  const n = V.length / DIM;
  for (let a = 0; a < n; a++) {
    const b = (a + 1) % n, i = a * DIM, j = b * DIM, o = a * 8, ho = Math.exp(Math.min(5, V[i + 4])), hi = Math.exp(Math.min(5, V[j + 3]));
    out[o] = V[i]; out[o + 1] = V[i + 1];
    out[o + 2] = V[i] + ho * Math.cos(V[i + 2]); out[o + 3] = V[i + 1] + ho * Math.sin(V[i + 2]);
    out[o + 4] = V[j] - hi * Math.cos(V[j + 2]); out[o + 5] = V[j + 1] - hi * Math.sin(V[j + 2]);
    out[o + 6] = V[j]; out[o + 7] = V[j + 1];
  }
  return out;
}

function sampleInto(C: Float64Array, per: number, X: Float64Array, Y: Float64Array): number {
  const n = C.length / 8;
  for (let a = 0, w = 0; a < n; a++) {
    const o = a * 8;
    for (let k = 0; k < per; k++, w++) {
      const u = k / per, v = 1 - u, b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u;
      X[w] = b0 * C[o] + b1 * C[o + 2] + b2 * C[o + 4] + b3 * C[o + 6];
      Y[w] = b0 * C[o + 1] + b1 * C[o + 3] + b2 * C[o + 5] + b3 * C[o + 7];
    }
  }
  return n * per;
}

/** Parçanın bir noktasındaki eğrilik (işaretsiz). */
function curvature(C: Float64Array, o: number, u: number): number {
  const v = 1 - u;
  const ax = C[o + 2] - C[o], ay = C[o + 3] - C[o + 1], bx = C[o + 4] - C[o + 2], by = C[o + 5] - C[o + 3], cx = C[o + 6] - C[o + 4], cy = C[o + 7] - C[o + 5];
  const dx = 3 * (v * v * ax + 2 * v * u * bx + u * u * cx), dy = 3 * (v * v * ay + 2 * v * u * by + u * u * cy);
  const sx = 6 * (v * (bx - ax) + u * (cx - bx)), sy = 6 * (v * (by - ay) + u * (cy - by));
  return Math.abs(dx * sy - dy * sx) / (dx * dx + dy * dy + 1e-6) ** 1.5;
}

class Refiner {
  private X = new Float64Array(0);
  private Y = new Float64Array(0);
  /** Sapmanın karşılaştırıldığı kontur örnekleri. */
  private picks = new Int32Array(0);
  private weight = 1;

  constructor(private c: Contour, private tol: number, private minRadius: number) {}

  /** Artıkların kareleri toplamı; A ve g verilirse normal denklemleri (ölçeklenmiş değişkenlerle) biriktirir. */
  private cost(V: Nodes, sharp: boolean, A?: Float64Array, g?: Float64Array): number {
    const { c, tol, X, Y } = this, n = V.length / DIM, N = n * DIM, C = controls(V), dense = sampleInto(C, DENSE, X, Y);
    const J = new Float64Array(8), at = new Int32Array(8);
    let sum = 0;
    const add = (r: number, count: number) => {
      sum += r * r;
      if (!A || !g) return;
      for (let p = 0; p < count; p++) {
        const j = J[p], i = at[p], row = i * N;
        if (!j) continue;
        g[i] += j * r;
        for (let q = 0; q < count; q++) if (at[q] <= i) A[row + at[q]] += j * J[q]; // yalnız alt üçgen okunur
      }
    };
    // Sıralı izdüşüm: kontur boyunca ilerlerken eğrideki en yakın örnek de birlikte ilerler.
    let ptr = 0, near = Infinity;
    for (let k = 0; k < dense; k++) { const d = (X[k] - c.x[this.picks[0]]) ** 2 + (Y[k] - c.y[this.picks[0]]) ** 2; if (d < near) { near = d; ptr = k; } }
    for (const q of this.picks) {
      const px = c.x[q], py = c.y[q];
      ptr = walk(X, Y, dense, ptr, px, py);
      const f = refineParam(C, ptr / DENSE, n, px, py), a = Math.floor(f) % n, u = f - Math.floor(f), v = 1 - u, o = a * 8, b = (a + 1) % n;
      const b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u;
      const ex = b0 * C[o] + b1 * C[o + 2] + b2 * C[o + 4] + b3 * C[o + 6] - px, ey = b0 * C[o + 1] + b1 * C[o + 3] + b2 * C[o + 5] + b3 * C[o + 7] - py;
      let tx = v * v * (C[o + 2] - C[o]) + 2 * v * u * (C[o + 4] - C[o + 2]) + u * u * (C[o + 6] - C[o + 4]);
      let ty = v * v * (C[o + 3] - C[o + 1]) + 2 * v * u * (C[o + 5] - C[o + 3]) + u * u * (C[o + 7] - C[o + 5]);
      const l = Math.hypot(tx, ty) || 1;
      tx /= l; ty /= l;
      const d = ((ex * ty - ey * tx) / tol), k = this.weight * (sharp ? 2 * Math.abs(d) : 1);
      if (A) {
        const nx = (k * ty) / tol, ny = (-k * tx) / tol, i = a * DIM, j = b * DIM;
        const ho = Math.exp(V[i + 4]), hi = Math.exp(V[j + 3]), ca = Math.cos(V[i + 2]), sa = Math.sin(V[i + 2]), cb = Math.cos(V[j + 2]), sb = Math.sin(V[j + 2]);
        at[0] = i; at[1] = i + 1; at[2] = i + 2; at[3] = i + 4; at[4] = j; at[5] = j + 1; at[6] = j + 2; at[7] = j + 3;
        J[0] = (b0 + b1) * nx * SCALE[0]; J[1] = (b0 + b1) * ny * SCALE[1];
        J[2] = b1 * ho * (ny * ca - nx * sa) * SCALE[2]; J[3] = b1 * ho * (nx * ca + ny * sa) * SCALE[4];
        J[4] = (b2 + b3) * nx * SCALE[0]; J[5] = (b2 + b3) * ny * SCALE[1];
        J[6] = b2 * hi * (nx * sb - ny * cb) * SCALE[2]; J[7] = -b2 * hi * (nx * cb + ny * sb) * SCALE[3];
      }
      add(this.weight * (sharp ? d * Math.abs(d) : d), 8);
    }
    for (let a = 0; a < n; a++) {
      const o = a * 8, b = (a + 1) % n, chord = Math.hypot(C[o + 6] - C[o], C[o + 7] - C[o + 1]) + 1e-9;
      const h1 = Math.exp(V[a * DIM + 4]) / chord, h2 = Math.exp(V[b * DIM + 3]) / chord;
      const one = (r: number, index: number, dr: number) => { at[0] = index; J[0] = dr; add(r, 1); };
      for (const [h, index] of [[h1, a * DIM + 4], [h2, b * DIM + 3]] as const) {
        if (h < HANDLE_MIN) one((HANDLE_MIN - h) * HANDLE_WEIGHT, index, -h * HANDLE_WEIGHT * SCALE[3]);
        else if (h > HANDLE_MAX) one((h - HANDLE_MAX) * HANDLE_WEIGHT, index, h * HANDLE_WEIGHT * SCALE[3]);
      }
      at[0] = a * DIM + 4; at[1] = b * DIM + 3; J[0] = h1 * BALANCE_WEIGHT * SCALE[4]; J[1] = -h2 * BALANCE_WEIGHT * SCALE[3];
      add((h1 - h2) * BALANCE_WEIGHT, 2);
      this.bend(V, C, a, add, J, at, !!A);
    }
    return sum;
  }

  /** Dar kıvrım cezası; türevi yalnızca ceza çıkan parçada, sonlu farkla. */
  private bend(V: Nodes, C: Float64Array, a: number, add: (r: number, count: number) => void, J: Float64Array, at: Int32Array, wantJ: boolean): void {
    const n = V.length / DIM, target = RADIUS_TARGET * this.minRadius;
    const value = (S: Float64Array, o: number, k: number) => Math.min(3, Math.max(0, curvature(S, o, k / (CURVE_SAMPLES - 1)) * target - 1)) * CURVE_WEIGHT;
    let any = false;
    const r = new Float64Array(CURVE_SAMPLES);
    for (let k = 0; k < CURVE_SAMPLES; k++) { r[k] = value(C, a * 8, k); if (r[k]) any = true; }
    if (!any) return;
    const b = (a + 1) % n, index = [a * DIM, a * DIM + 1, a * DIM + 2, a * DIM + 4, b * DIM, b * DIM + 1, b * DIM + 2, b * DIM + 3];
    const D: Float64Array[] = [];
    if (wantJ) {
      // İki düğümlü yerel kopya: komşu parçaları yeniden hesaplamaya gerek yok.
      const local = new Float64Array(2 * DIM);
      for (let p = 0; p < 8; p++) {
        local.set(V.subarray(a * DIM, a * DIM + DIM), 0); local.set(V.subarray(b * DIM, b * DIM + DIM), DIM);
        const slot = [0, 1, 2, 4, DIM, DIM + 1, DIM + 2, DIM + 3][p], h = 0.01 * SCALE[slot % DIM];
        local[slot] += h;
        const S = controls(local), row = new Float64Array(CURVE_SAMPLES);
        for (let k = 0; k < CURVE_SAMPLES; k++) row[k] = (value(S, 0, k) - r[k]) / 0.01;
        D.push(row);
      }
    }
    for (let k = 0; k < CURVE_SAMPLES; k++) {
      if (!r[k]) continue;
      for (let p = 0; p < 8; p++) { at[p] = index[p]; J[p] = wantJ ? D[p][k] : 0; }
      add(r[k], 8);
    }
  }

  run(V: Nodes, tol: number, iterations: number): Nodes {
    const n = V.length / DIM, N = n * DIM, keep = this.tol;
    this.tol = tol;
    if (this.X.length < n * DENSE) { this.X = new Float64Array(n * DENSE); this.Y = new Float64Array(n * DENSE); }
    const count = Math.min(this.c.n, Math.max(26 * n, Math.min(420, Math.round((this.c.n * this.c.spacing) / 0.35))));
    this.picks = Int32Array.from({ length: count }, (_, i) => Math.floor((i * this.c.n) / count));
    this.weight = Math.sqrt((26 * n) / count);
    for (const sharp of [false, true]) {
      let lambda = 1e-2, A = new Float64Array(N * N), g = new Float64Array(N), cur = this.cost(V, sharp, A, g);
      for (let it = 0; it < iterations; it++) {
        let next: Nodes | null = null, value = cur;
        for (let tries = 0; tries < 5; tries++) {
          const step = solveDamped(A, g, N, lambda);
          if (step) {
            const W = V.slice();
            for (let i = 0; i < N; i++) W[i] -= step[i] * SCALE[i % DIM];
            value = this.cost(W, sharp);
            if (value < cur) { next = W; break; }
          }
          lambda *= 5;
        }
        if (!next) break;
        const gain = 1 - value / cur;
        V = next; lambda = Math.max(1e-7, lambda / 5);
        if (gain < 3e-4) break;
        A = new Float64Array(N * N); g = new Float64Array(N);
        cur = this.cost(V, sharp, A, g);
      }
    }
    this.tol = keep;
    return V;
  }
}

/** Örnek dizisinde, bulunulan yerin komşuluğundaki en yakın örnek. */
function walk(X: Float64Array, Y: Float64Array, n: number, from: number, px: number, py: number): number {
  let best = from, near = (X[from] - px) ** 2 + (Y[from] - py) ** 2;
  for (const dir of [1, -1]) {
    for (let k = 1, miss = 0; miss < 4 && k < n; k++) {
      const i = (((from + dir * k) % n) + n) % n, d = (X[i] - px) ** 2 + (Y[i] - py) ** 2;
      if (d < near) { near = d; best = i; miss = 0; } else miss++;
    }
  }
  return best;
}

/** (parça + parametre) değerini noktaya en yakın olacak şekilde iki Newton adımıyla inceltir. */
function refineParam(C: Float64Array, f: number, n: number, px: number, py: number): number {
  for (let it = 0; it < 2; it++) {
    const a = ((Math.floor(f) % n) + n) % n, u = f - Math.floor(f), v = 1 - u, o = a * 8;
    const x = v * v * v * C[o] + 3 * v * v * u * C[o + 2] + 3 * v * u * u * C[o + 4] + u * u * u * C[o + 6] - px;
    const y = v * v * v * C[o + 1] + 3 * v * v * u * C[o + 3] + 3 * v * u * u * C[o + 5] + u * u * u * C[o + 7] - py;
    const dx = 3 * (v * v * (C[o + 2] - C[o]) + 2 * v * u * (C[o + 4] - C[o + 2]) + u * u * (C[o + 6] - C[o + 4]));
    const dy = 3 * (v * v * (C[o + 3] - C[o + 1]) + 2 * v * u * (C[o + 5] - C[o + 3]) + u * u * (C[o + 7] - C[o + 5]));
    const den = dx * dx + dy * dy;
    if (den < 1e-9) break;
    f += Math.max(-1 / DENSE, Math.min(1 / DENSE, -(x * dx + y * dy) / den));
  }
  return ((f % n) + n) % n;
}

/**
 * (A + λ·köşegen)·x = g; simetrik pozitif tanımlı değilse null. Düğümler yalnız komşularıyla bağlı olduğundan matris
 * (son düğümün satırları dışında) banttır; her satırda ilk dolu sütundan önceki sıfırlar atlanır.
 */
function solveDamped(A: Float64Array, g: Float64Array, N: number, lambda: number): Float64Array | null {
  const L = new Float64Array(N * N), x = Float64Array.from(g), first = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const ri = i * N;
    let f = 0;
    while (f < i && !A[ri + f]) f++;
    first[i] = f;
    for (let j = f; j <= i; j++) {
      const rj = j * N;
      let s = A[ri + j] + (i === j ? lambda * (A[ri + i] + 1e-3) + 1e-12 : 0);
      for (let k = Math.max(f, first[j]); k < j; k++) s -= L[ri + k] * L[rj + k];
      if (i === j) { if (!(s > 0)) return null; L[ri + i] = Math.sqrt(s); } else L[ri + j] = s / L[rj + j];
    }
  }
  for (let i = 0; i < N; i++) { let s = x[i]; for (let k = first[i]; k < i; k++) s -= L[i * N + k] * x[k]; x[i] = s / L[i * N + i]; }
  for (let i = N - 1; i >= 0; i--) { x[i] /= L[i * N + i]; for (let k = first[i]; k < i; k++) x[k] -= L[i * N + k] * x[i]; }
  return x;
}

// ---------- 3. Denetim ve nokta silme ----------

const CHECK = 48;

/** Eğri ile kontur arasındaki en büyük uzaklık, iki yönde. */
function deviation(c: Contour, V: Nodes): number {
  const C = controls(V), n = (V.length / DIM) * CHECK, X = new Float64Array(n), Y = new Float64Array(n);
  sampleInto(C, CHECK, X, Y);
  const oneWay = (ax: Float64Array, ay: Float64Array, an: number, bx: Float64Array, by: Float64Array, bn: number) => {
    let ptr = 0, near = Infinity, worst = 0;
    for (let k = 0; k < bn; k++) { const d = (bx[k] - ax[0]) ** 2 + (by[k] - ay[0]) ** 2; if (d < near) { near = d; ptr = k; } }
    for (let i = 0; i < an; i++) {
      ptr = walk(bx, by, bn, ptr, ax[i], ay[i]);
      let d = Infinity;
      for (const k of [(ptr + bn - 1) % bn, ptr]) {
        const q = (k + 1) % bn, ex = bx[q] - bx[k], ey = by[q] - by[k], l = ex * ex + ey * ey;
        const t = l ? Math.max(0, Math.min(1, ((ax[i] - bx[k]) * ex + (ay[i] - by[k]) * ey) / l)) : 0;
        d = Math.min(d, (ax[i] - bx[k] - t * ex) ** 2 + (ay[i] - by[k] - t * ey) ** 2);
      }
      if (d > worst) worst = d;
    }
    return Math.sqrt(worst);
  };
  return Math.max(oneWay(X, Y, n, c.x, c.y, c.n), oneWay(c.x, c.y, c.n, X, Y, n));
}

function tightest(V: Nodes): number {
  const C = controls(V);
  let most = 0;
  for (let o = 0; o < C.length; o += 8) for (let k = 0; k <= 48; k++) most = Math.max(most, curvature(C, o, k / 48));
  return most ? 1 / most : Infinity;
}

interface Solution { V: Nodes; error: number }

export function fitMinimal(contour: Coord[], o: MinFitOptions): MinFit | null {
  return planMinimal(contour, o.tolerance)?.fit(o.minRadius) ?? null;
}

export interface MinFitPlan { /** Beklenen nokta sayısı (yalnız dinamik programlama; ucuz). */ nodes: number; fit(minRadius: number): MinFit | null }

/** Aynı konturu birkaç yarıçapla denemek ya da konturları nokta sayısına göre karşılaştırmak için iki aşamalı kullanım. */
export function planMinimal(contour: Coord[], tolerance: number): MinFitPlan | null {
  if (contour.length < 16) return null;
  const c = toContour(contour), tol = Math.max(1e-6, tolerance), spans = fitSpans(c, 2.4 * tol);
  const guess = shortestLoop(c, spans, ESTIMATE * tol);
  return { nodes: guess ? Math.max(MIN_NODES, guess.length / DIM) : c.n, fit: (minRadius) => solve(c, spans, tol, minRadius) };
}

/** Nokta sayısı tahmininde kullanılan gevşeklik: iyileştirme ve silmeden sonra kalan sayıya en yakın düşen değer. */
const ESTIMATE = 2.1;

function solve(c: Contour, spans: Spans, tol: number, minRadius: number): MinFit | null {
  const refiner = new Refiner(c, tol, minRadius);
  const check = (V: Nodes): Solution | null => {
    const error = deviation(c, V);
    return error <= tol && tightest(V) >= minRadius ? { V, error } : null;
  };
  /** Kabul edilene dek iki kez: ikincisinde hedef tolerans dar tutulur, uçlar daha güçlü çekilir. */
  const settle = (V: Nodes, iterations: number): Solution | null => {
    const W = refiner.run(V, tol, iterations), first = check(W);
    if (first || deviation(c, W) > HOPELESS * tol) return first;
    return check(refiner.run(W, 0.6 * tol, iterations));
  };
  const better = (a: Solution, b: Solution) => a.V.length - b.V.length || a.error - b.error;

  const found: Solution[] = [], seen = new Set<string>();
  // Dinamik programlama noktaları kontura çivili sayar; iyileştirme payı olduğu için gevşek toleransla başlanır.
  for (const f of [2.4, 2.1, 1.8, 1.55, 1.35, 1.2, 1.05, 0.9, 0.75, 0.6, 0.5]) {
    const V = shortestLoop(c, spans, tol * f);
    if (!V || V.length / DIM < MIN_NODES) continue;
    const key = V.join();
    if (seen.has(key)) continue;
    seen.add(key);
    if (found.length && V.length / DIM > Math.min(...found.map((s) => s.V.length / DIM)) + 2) break;
    const s = settle(V, 25);
    if (s) found.push(s);
    if (found.length === 3) break;
  }
  if (!found.length) return null;

  const reduce = (best: Solution): Solution => {
    while (best.V.length / DIM > MIN_NODES) {
      let hit: Solution | null = null;
      for (const V of removals(c, best.V).slice(0, TRIALS)) if ((hit = settle(V, 30))) break;
      if (!hit) break;
      best = hit;
    }
    return best;
  };
  found.sort(better);
  const solution = found.slice(0, 2).map(reduce).sort(better).find((s) => !crosses(s.V));
  if (!solution) return null;
  return { path: toPath(solution.V), error: solution.error, minRadius: tightest(solution.V) };
}

/** İlk iyileştirmeden sonra sapması toleransın bu katını aşan çözüm ikinci turda da kurtulmaz. */
const HOPELESS = 1.4;

/** Silme denemesi sayısı: komşularını tek kübikle bağlamanın en az bozduğu noktalar. */
const TRIALS = 5;

/** Her noktanın silinmiş hali, tahmini bozulmaya göre sıralı; komşu tutamaçları yeni aralığa göre ayarlanmış. */
function removals(c: Contour, V: Nodes): Nodes[] {
  const n = V.length / DIM, on = new Int32Array(n), r = new Float64Array(3), out: { V: Nodes; error: number }[] = [];
  for (let i = 0; i < n; i++) {
    let near = Infinity;
    for (let k = 0; k < c.n; k++) { const d = (c.x[k] - V[i * DIM]) ** 2 + (c.y[k] - V[i * DIM + 1]) ** 2; if (d < near) { near = d; on[i] = k; } }
  }
  for (let j = 0; j < n; j++) {
    const a = (j + n - 1) % n, b = (j + 1) % n, A = a * DIM, B = b * DIM;
    fitSpan(c, on[a], (on[b] - on[a] + c.n) % c.n || c.n, V[A], V[A + 1], Math.cos(V[A + 2]), Math.sin(V[A + 2]), V[B], V[B + 1], -Math.cos(V[B + 2]), -Math.sin(V[B + 2]), r);
    const W = new Float64Array((n - 1) * DIM);
    for (let i = 0, w = 0; i < n; i++) {
      if (i === j) continue;
      W.set(V.subarray(i * DIM, i * DIM + DIM), w * DIM);
      if (i === a) W[w * DIM + 4] = Math.log(r[1]);
      if (i === b) W[w * DIM + 3] = Math.log(r[2]);
      w++;
    }
    out.push({ V: W, error: r[0] });
  }
  return out.sort((p, q) => p.error - q.error).map((x) => x.V);
}

function crosses(V: Nodes): boolean {
  const per = 24, n = (V.length / DIM) * per, X = new Float64Array(n), Y = new Float64Array(n);
  sampleInto(controls(V), per, X, Y);
  return selfIntersects(Array.from({ length: n }, (_, i) => ({ x: X[i], y: Y[i] })));
}

function toPath(V: Nodes): Pt[] {
  const C = controls(V), n = V.length / DIM;
  return Array.from({ length: n }, (_, a) => {
    const o = a * 8, p = ((a + n - 1) % n) * 8;
    return { x: C[o], y: C[o + 1], handleIn: { x: C[p + 4], y: C[p + 5] }, handleOut: { x: C[o + 2], y: C[o + 3] } };
  });
}
