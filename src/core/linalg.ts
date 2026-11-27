/**
 * Dense linear algebra for small systems (≤ a few hundred rows). Dependency-free and
 * deterministic: same input ⇒ bit-identical output on any IEEE-754 engine.
 */

import type { Eigenvalue } from './types';

export type Matrix = number[][];

export function zeros(rows: number, cols: number): Matrix {
  return Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
}

export function clone(a: Matrix): Matrix {
  return a.map((r) => r.slice());
}

export function transpose(a: Matrix): Matrix {
  const rows = a.length;
  const cols = rows === 0 ? 0 : a[0]!.length;
  const t = zeros(cols, rows);
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) t[j]![i] = a[i]![j]!;
  return t;
}

export function matMul(a: Matrix, b: Matrix): Matrix {
  const n = a.length;
  const k = b.length;
  const m = k === 0 ? 0 : b[0]!.length;
  const out = zeros(n, m);
  for (let i = 0; i < n; i++) {
    const ai = a[i]!;
    const oi = out[i]!;
    for (let p = 0; p < k; p++) {
      const aip = ai[p]!;
      if (aip === 0) continue;
      const bp = b[p]!;
      for (let j = 0; j < m; j++) oi[j]! += aip * bp[j]!;
    }
  }
  return out;
}

export function maxAbs(a: Matrix): number {
  let m = 0;
  for (const r of a) for (const v of r) m = Math.max(m, Math.abs(v));
  return m;
}

export interface Rref {
  r: Matrix;
  pivots: number[];
}

/** Reduced row-echelon form with partial pivoting; |x| ≤ tol·max|A| is treated as zero. */
export function rref(a: Matrix, relTol = 1e-10): Rref {
  const r = clone(a);
  const rows = r.length;
  const cols = rows === 0 ? 0 : r[0]!.length;
  const tol = relTol * Math.max(1, maxAbs(r));
  const pivots: number[] = [];
  let lead = 0;
  for (let c = 0; c < cols && lead < rows; c++) {
    let best = lead;
    for (let i = lead + 1; i < rows; i++) if (Math.abs(r[i]![c]!) > Math.abs(r[best]![c]!)) best = i;
    if (Math.abs(r[best]![c]!) <= tol) {
      for (let i = lead; i < rows; i++) r[i]![c] = 0;
      continue;
    }
    [r[lead], r[best]] = [r[best]!, r[lead]!];
    const pr = r[lead]!;
    const pv = pr[c]!;
    for (let j = c; j < cols; j++) pr[j]! /= pv;
    for (let i = 0; i < rows; i++) {
      if (i === lead) continue;
      const ri = r[i]!;
      const f = ri[c]!;
      if (f === 0) continue;
      for (let j = c; j < cols; j++) ri[j]! -= f * pr[j]!;
      ri[c] = 0;
    }
    pivots.push(c);
    lead++;
  }
  return { r, pivots };
}

export function rank(a: Matrix, relTol = 1e-10): number {
  return rref(a, relTol).pivots.length;
}

/**
 * Basis of the right null space {x : A·x = 0}, one vector per free column.
 * Vectors are scaled so the smallest-magnitude nonzero entry is ±1 and snapped to
 * nearby integers, which yields human-readable conserved moieties / cycles.
 */
export function nullSpace(a: Matrix, relTol = 1e-10): number[][] {
  const cols = a.length === 0 ? 0 : a[0]!.length;
  if (cols === 0) return [];
  const { r, pivots } = rref(a, relTol);
  const pivotSet = new Set(pivots);
  const basis: number[][] = [];
  for (let free = 0; free < cols; free++) {
    if (pivotSet.has(free)) continue;
    const v = new Array<number>(cols).fill(0);
    v[free] = 1;
    pivots.forEach((pc, row) => {
      v[pc] = -r[row]![free]!;
    });
    basis.push(prettify(v));
  }
  return basis;
}

/** Left null space {y : yᵀ·A = 0} = null space of Aᵀ. */
export function leftNullSpace(a: Matrix, relTol = 1e-10): number[][] {
  if (a.length === 0) return [];
  if (a[0]!.length === 0) {
    // No columns: every row vector is in the left null space.
    return a.map((_, i) => a.map((__, j) => (i === j ? 1 : 0)));
  }
  return nullSpace(transpose(a), relTol);
}

function prettify(v: number[]): number[] {
  let minNz = Infinity;
  for (const x of v) if (Math.abs(x) > 1e-12) minNz = Math.min(minNz, Math.abs(x));
  if (!Number.isFinite(minNz)) return v;
  return v.map((x) => {
    const s = x / minNz;
    const rounded = Math.round(s);
    const snapped = Math.abs(s - rounded) < 1e-9 ? rounded : s;
    return snapped === 0 ? 0 : snapped; // normalise -0
  });
}

// ───────────────────────────── Eigenvalues ─────────────────────────────

/**
 * Eigenvalues of a real square matrix: Gauss-similarity reduction to upper Hessenberg
 * form (ELMHES) followed by the Francis double-shift QR iteration (HQR), after
 * Wilkinson & Reinsch / EISPACK. Returns null if the iteration fails to converge.
 */
export function eigenvalues(input: Matrix, maxItsPerEigen = 60): Eigenvalue[] | null {
  const n = input.length;
  if (n === 0) return [];
  for (const row of input) {
    if (row.length !== n) throw new Error('eigenvalues: matrix must be square');
    for (const x of row) if (!Number.isFinite(x)) return null;
  }
  // 1-based working copy to mirror the reference algorithm exactly.
  const a: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= n; j++) a[i]![j] = input[i - 1]![j - 1]!;

  elmhes(a, n);
  for (let i = 3; i <= n; i++) for (let j = 1; j <= i - 2; j++) a[i]![j] = 0;

  const wr = new Array<number>(n + 1).fill(0);
  const wi = new Array<number>(n + 1).fill(0);
  if (!hqr(a, n, wr, wi, maxItsPerEigen)) return null;

  const out: Eigenvalue[] = [];
  for (let i = 1; i <= n; i++) out.push({ re: wr[i]! === 0 ? 0 : wr[i]!, im: wi[i]! === 0 ? 0 : wi[i]! });
  // Deterministic ordering: descending real part, then descending imaginary part.
  out.sort((x, y) => y.re - x.re || y.im - x.im);
  return out;
}

function elmhes(a: number[][], n: number): void {
  for (let m = 2; m < n; m++) {
    let x = 0;
    let i = m;
    for (let j = m; j <= n; j++) {
      if (Math.abs(a[j]![m - 1]!) > Math.abs(x)) {
        x = a[j]![m - 1]!;
        i = j;
      }
    }
    if (i !== m) {
      for (let j = m - 1; j <= n; j++) [a[i]![j], a[m]![j]] = [a[m]![j]!, a[i]![j]!];
      for (let j = 1; j <= n; j++) [a[j]![i], a[j]![m]] = [a[j]![m]!, a[j]![i]!];
    }
    if (x !== 0) {
      for (i = m + 1; i <= n; i++) {
        let y = a[i]![m - 1]!;
        if (y !== 0) {
          y /= x;
          a[i]![m - 1] = y;
          for (let j = m; j <= n; j++) a[i]![j]! -= y * a[m]![j]!;
          for (let j = 1; j <= n; j++) a[j]![m]! += y * a[j]![i]!;
        }
      }
    }
  }
}

const sign = (a: number, b: number): number => (b >= 0 ? Math.abs(a) : -Math.abs(a));

function hqr(a: number[][], n: number, wr: number[], wi: number[], maxIts: number): boolean {
  let anorm = 0;
  for (let i = 1; i <= n; i++) for (let j = Math.max(i - 1, 1); j <= n; j++) anorm += Math.abs(a[i]![j]!);
  let nn = n;
  let t = 0;
  let p = 0, q = 0, r = 0, s = 0, w = 0, x = 0, y = 0, z = 0;
  while (nn >= 1) {
    let its = 0;
    let l: number;
    do {
      for (l = nn; l >= 2; l--) {
        s = Math.abs(a[l - 1]![l - 1]!) + Math.abs(a[l]![l]!);
        if (s === 0) s = anorm;
        if (Math.abs(a[l]![l - 1]!) + s === s) {
          a[l]![l - 1] = 0;
          break;
        }
      }
      x = a[nn]![nn]!;
      if (l === nn) {
        wr[nn] = x + t;
        wi[nn--] = 0;
      } else {
        y = a[nn - 1]![nn - 1]!;
        w = a[nn]![nn - 1]! * a[nn - 1]![nn]!;
        if (l === nn - 1) {
          p = 0.5 * (y - x);
          q = p * p + w;
          z = Math.sqrt(Math.abs(q));
          x += t;
          if (q >= 0) {
            z = p + sign(z, p);
            wr[nn - 1] = wr[nn] = x + z;
            if (z !== 0) wr[nn] = x - w / z;
            wi[nn - 1] = wi[nn] = 0;
          } else {
            wr[nn - 1] = wr[nn] = x + p;
            wi[nn - 1] = -(wi[nn] = z);
          }
          nn -= 2;
        } else {
          if (its === maxIts) return false;
          if (its === 10 || its === 20) {
            // Exceptional shift.
            t += x;
            for (let i = 1; i <= nn; i++) a[i]![i]! -= x;
            s = Math.abs(a[nn]![nn - 1]!) + Math.abs(a[nn - 1]![nn - 2]!);
            y = x = 0.75 * s;
            w = -0.4375 * s * s;
          }
          ++its;
          let m: number;
          for (m = nn - 2; m >= l; m--) {
            z = a[m]![m]!;
            r = x - z;
            s = y - z;
            p = (r * s - w) / a[m + 1]![m]! + a[m]![m + 1]!;
            q = a[m + 1]![m + 1]! - z - r - s;
            r = a[m + 2]![m + 1]!;
            s = Math.abs(p) + Math.abs(q) + Math.abs(r);
            p /= s;
            q /= s;
            r /= s;
            if (m === l) break;
            const u = Math.abs(a[m]![m - 1]!) * (Math.abs(q) + Math.abs(r));
            const v = Math.abs(p) * (Math.abs(a[m - 1]![m - 1]!) + Math.abs(z) + Math.abs(a[m + 1]![m + 1]!));
            if (u + v === v) break;
          }
          for (let i = m + 2; i <= nn; i++) {
            a[i]![i - 2] = 0;
            if (i !== m + 2) a[i]![i - 3] = 0;
          }
          for (let k = m; k <= nn - 1; k++) {
            if (k !== m) {
              p = a[k]![k - 1]!;
              q = a[k + 1]![k - 1]!;
              r = 0;
              if (k !== nn - 1) r = a[k + 2]![k - 1]!;
              if ((x = Math.abs(p) + Math.abs(q) + Math.abs(r)) !== 0) {
                p /= x;
                q /= x;
                r /= x;
              }
            }
            if ((s = sign(Math.sqrt(p * p + q * q + r * r), p)) !== 0) {
              if (k === m) {
                if (l !== m) a[k]![k - 1] = -a[k]![k - 1]!;
              } else {
                a[k]![k - 1] = -s * x;
              }
              p += s;
              x = p / s;
              y = q / s;
              z = r / s;
              q /= p;
              r /= p;
              for (let j = k; j <= nn; j++) {
                p = a[k]![j]! + q * a[k + 1]![j]!;
                if (k !== nn - 1) {
                  p += r * a[k + 2]![j]!;
                  a[k + 2]![j]! -= p * z;
                }
                a[k + 1]![j]! -= p * y;
                a[k]![j]! -= p * x;
              }
              const mmin = nn < k + 3 ? nn : k + 3;
              for (let i = l; i <= mmin; i++) {
                p = x * a[i]![k]! + y * a[i]![k + 1]!;
                if (k !== nn - 1) {
                  p += z * a[i]![k + 2]!;
                  a[i]![k + 2]! -= p * r;
                }
                a[i]![k + 1]! -= p * q;
                a[i]![k]! -= p;
              }
            }
          }
        }
      }
    } while (l < nn - 1);
  }
  return true;
}
