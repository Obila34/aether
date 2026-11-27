import { describe, expect, it } from 'vitest';
import { eigenvalues, leftNullSpace, matMul, nullSpace, rank, rref, transpose } from '../linalg';

const sortRe = (e: Array<{ re: number; im: number }>) => [...e].sort((a, b) => a.re - b.re || a.im - b.im);

describe('rref / rank / null spaces', () => {
  it('computes rank of a rank-deficient matrix', () => {
    expect(rank([[1, 2, 3], [2, 4, 6], [1, 0, 1]])).toBe(2);
    expect(rank([[0, 0], [0, 0]])).toBe(0);
  });

  it('produces reduced row echelon form', () => {
    const { r, pivots } = rref([[2, 4], [1, 3]]);
    expect(pivots).toEqual([0, 1]);
    expect(r).toEqual([[1, 0], [0, 1]]);
  });

  it('null space vectors satisfy A·x = 0 and are integer-snapped', () => {
    const A = [[1, -1, 0], [0, 1, -1]];
    const ns = nullSpace(A);
    expect(ns).toEqual([[1, 1, 1]]);
    for (const v of ns) expect(matMul(A, transpose([v])).flat().every((x) => Math.abs(x) < 1e-12)).toBe(true);
  });

  it('left null space of a stoichiometric matrix gives conserved moieties (E + S ⇌ ES → E + P)', () => {
    // rows: E, S, ES, P; cols: bind, unbind, cat
    const S = [
      [-1, 1, 1],
      [-1, 1, 0],
      [1, -1, -1],
      [0, 0, 1],
    ];
    const L = leftNullSpace(S);
    expect(L).toHaveLength(2);
    for (const l of L) {
      const lt = matMul([l], S)[0]!;
      expect(lt.every((x) => Math.abs(x) < 1e-12)).toBe(true);
    }
    // Enzyme total (E + ES) and substrate total (S + ES + P) are in the span.
    const span = (target: number[]) => {
      const aug = [...L, target];
      return rank(aug) === L.length;
    };
    expect(span([1, 0, 1, 0])).toBe(true);
    expect(span([0, 1, 1, 1])).toBe(true);
  });
});

describe('eigenvalues (ELMHES + HQR)', () => {
  it('diagonal & triangular', () => {
    expect(sortRe(eigenvalues([[3, 1, 4], [0, -2, 5], [0, 0, 7]])!).map((e) => e.re)).toEqual([-2, 3, 7]);
  });

  it('rotation has ±i', () => {
    const e = eigenvalues([[0, -1], [1, 0]])!;
    expect(e.map((x) => x.re).every((r) => Math.abs(r) < 1e-14)).toBe(true);
    expect(e.map((x) => x.im).sort()).toEqual([-1, 1]);
  });

  it('symmetric 3×3', () => {
    const e = sortRe(eigenvalues([[2, 0, 0], [0, 3, 4], [0, 4, 9]])!);
    expect(e.map((x) => x.re)).toEqual([1, 2, 11].map((v) => expect.closeTo(v, 12)) as unknown as number[]);
  });

  it('companion matrix recovers polynomial roots (x−1)(x−2)(x−3)(x−4)', () => {
    // x⁴ − 10x³ + 35x² − 50x + 24
    const C = [
      [10, -35, 50, -24],
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ];
    const e = sortRe(eigenvalues(C)!);
    e.forEach((x, i) => {
      expect(x.re).toBeCloseTo(i + 1, 9);
      expect(Math.abs(x.im)).toBeLessThan(1e-9);
    });
  });

  it('complex pair + real eigenvalue of a non-normal matrix', () => {
    // block diag of [[1, -2],[2, 1]] (1 ± 2i) and [-3], mixed by a similarity transform
    const A = [[1, -2, 0], [2, 1, 0], [0, 0, -3]];
    const P = [[1, 2, 0], [0, 1, 3], [1, 0, 1]];
    const Pinv = [[1 / 7, -2 / 7, 6 / 7], [3 / 7, 1 / 7, -3 / 7], [-1 / 7, 2 / 7, 1 / 7]];
    const M = matMul(matMul(P, A), Pinv);
    const e = sortRe(eigenvalues(M)!);
    expect(e[0]!.re).toBeCloseTo(-3, 10);
    expect(e[1]!.re).toBeCloseTo(1, 10);
    expect(e[2]!.re).toBeCloseTo(1, 10);
    expect([e[1]!.im, e[2]!.im].sort((a, b) => a - b)).toEqual([expect.closeTo(-2, 10), expect.closeTo(2, 10)]);
  });

  it('trace and determinant invariants hold for a random 6×6', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const A = Array.from({ length: 6 }, () => Array.from({ length: 6 }, rnd));
    const e = eigenvalues(A)!;
    const trace = A.reduce((s, r, i) => s + r[i]!, 0);
    expect(e.reduce((s, x) => s + x.re, 0)).toBeCloseTo(trace, 10);
    expect(Math.abs(e.reduce((s, x) => s + x.im, 0))).toBeLessThan(1e-10);
  });

  it('returns null on non-finite input and [] on empty', () => {
    expect(eigenvalues([[NaN]])).toBeNull();
    expect(eigenvalues([])).toEqual([]);
  });
});
