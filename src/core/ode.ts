/**
 * Classical 4th-order Runge–Kutta with step-doubling error control.
 *
 * Each trial step of size h is computed once as a full step and once as two half
 * steps; the difference (÷15, Richardson) estimates the local error. Steps are
 * rejected and shrunk on: error above tolerance, NaN/±Infinity, or a non-negative
 * variable dropping below −negativeTolerance. If h must fall below hMin, or the step
 * budget runs out, integration stops with a typed anomaly — the integrator never
 * silently returns garbage. Output is sampled on an exact fixed grid, so the
 * trajectory is fully deterministic for a given input.
 */

import type { Violation } from './types';

export type Rhs = (t: number, y: Float64Array, dydt: Float64Array) => void;

export interface Rk4Options {
  tEnd: number;
  /** Maximum (and initial) step size. */
  hMax: number;
  outputInterval: number;
  absTol?: number;
  relTol?: number;
  hMin?: number;
  maxSteps?: number;
  nonNegative?: boolean[];
  /** Absolute slack below zero before a value counts as a negative concentration. */
  negativeTolerance?: number;
  divergenceLimit?: number;
  variables?: string[];
}

export interface Rk4Result {
  t: number[];
  y: number[][];
  status: 'ok' | 'failed';
  acceptedSteps: number;
  rejectedSteps: number;
  minStep: number;
  maxStep: number;
  failure: Violation | null;
}

class Rk4Stepper {
  private readonly k1: Float64Array;
  private readonly k2: Float64Array;
  private readonly k3: Float64Array;
  private readonly k4: Float64Array;
  private readonly tmp: Float64Array;
  constructor(private readonly f: Rhs, n: number) {
    this.k1 = new Float64Array(n);
    this.k2 = new Float64Array(n);
    this.k3 = new Float64Array(n);
    this.k4 = new Float64Array(n);
    this.tmp = new Float64Array(n);
  }
  step(t: number, y: Float64Array, h: number, out: Float64Array): void {
    const { k1, k2, k3, k4, tmp, f } = this;
    const n = y.length;
    f(t, y, k1);
    for (let i = 0; i < n; i++) tmp[i] = y[i]! + 0.5 * h * k1[i]!;
    f(t + 0.5 * h, tmp, k2);
    for (let i = 0; i < n; i++) tmp[i] = y[i]! + 0.5 * h * k2[i]!;
    f(t + 0.5 * h, tmp, k3);
    for (let i = 0; i < n; i++) tmp[i] = y[i]! + h * k3[i]!;
    f(t + h, tmp, k4);
    for (let i = 0; i < n; i++) out[i] = y[i]! + (h / 6) * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!);
  }
}

/** Single fixed RK4 step (exposed for convergence-order tests). */
export function rk4Step(f: Rhs, t: number, y: ArrayLike<number>, h: number): Float64Array {
  const y0 = Float64Array.from(y);
  const out = new Float64Array(y0.length);
  new Rk4Stepper(f, y0.length).step(t, y0, h, out);
  return out;
}

/** Fixed-step RK4 over [0, tEnd] with n steps (exposed for convergence-order tests). */
export function rk4Fixed(f: Rhs, y0: ArrayLike<number>, tEnd: number, n: number): Float64Array {
  const stepper = new Rk4Stepper(f, y0.length);
  let y: Float64Array = Float64Array.from(y0);
  let next: Float64Array = new Float64Array(y.length);
  const h = tEnd / n;
  for (let k = 0; k < n; k++) {
    stepper.step(k * h, y, h, next);
    [y, next] = [next, y];
  }
  return y;
}

export function integrateRk4(f: Rhs, y0: ArrayLike<number>, opts: Rk4Options): Rk4Result {
  const n = y0.length;
  const absTol = opts.absTol ?? 1e-9;
  const relTol = opts.relTol ?? 1e-7;
  const hMax = opts.hMax;
  const hMin = opts.hMin ?? Math.max(1e-12, opts.tEnd * 1e-12);
  const maxSteps = opts.maxSteps ?? 200_000;
  const negTol = opts.negativeTolerance ?? 1e-9;
  const divergence = opts.divergenceLimit ?? 1e12;
  const nonNeg = opts.nonNegative ?? new Array<boolean>(n).fill(true);
  const name = (i: number): string => opts.variables?.[i] ?? `y[${i}]`;

  if (!(opts.tEnd > 0) || !(hMax > 0) || !(opts.outputInterval > 0)) {
    throw new RangeError('integrateRk4: tEnd, hMax and outputInterval must be positive');
  }

  const stepper = new Rk4Stepper(f, n);
  let y: Float64Array = Float64Array.from(y0);
  const full = new Float64Array(n);
  const half = new Float64Array(n);
  let two: Float64Array = new Float64Array(n);

  const ts: number[] = [0];
  const ys: number[][] = [Array.from(y)];
  let t = 0;
  let h = Math.min(hMax, opts.outputInterval);
  let accepted = 0;
  let rejected = 0;
  let minStep = Infinity;
  let maxStep = 0;
  let outIndex = 1;
  const nOut = Math.round(opts.tEnd / opts.outputInterval);
  const outputTime = (k: number): number => (k >= nOut ? opts.tEnd : k * opts.outputInterval);

  const fail = (code: Violation['code'], target: string, message: string, residual?: number): Rk4Result => ({
    t: ts,
    y: ys,
    status: 'failed',
    acceptedSteps: accepted,
    rejectedSteps: rejected,
    minStep: Number.isFinite(minStep) ? minStep : 0,
    maxStep,
    failure: { code, severity: 'error', target, message, ...(residual !== undefined ? { residual } : {}) },
  });

  while (outIndex <= nOut) {
    const tTarget = outputTime(outIndex);
    while (t < tTarget) {
      if (accepted + rejected >= maxSteps) {
        return fail(
          'STIFF_DIVERGENCE',
          'integrator',
          `Step budget (${maxSteps}) exhausted at t=${t.toPrecision(6)}; the system is likely stiff on this horizon.`,
        );
      }
      const remaining = tTarget - t;
      const landing = h >= remaining * (1 - 1e-12);
      const hTry = landing ? remaining : h;

      stepper.step(t, y, hTry, full);
      stepper.step(t, y, hTry / 2, half);
      stepper.step(t + hTry / 2, half, hTry / 2, two);

      let err = 0;
      let bad: { kind: 'nonfinite' | 'negative' | 'divergent'; i: number } | null = null;
      for (let i = 0; i < n; i++) {
        const v = two[i]!;
        if (!Number.isFinite(v)) {
          bad = { kind: 'nonfinite', i };
          break;
        }
        if (Math.abs(v) > divergence) {
          bad = { kind: 'divergent', i };
          break;
        }
        if (nonNeg[i] && v < -negTol) {
          bad = { kind: 'negative', i };
          break;
        }
        const scale = absTol + relTol * Math.max(Math.abs(y[i]!), Math.abs(v));
        err = Math.max(err, Math.abs(v - full[i]!) / 15 / scale);
      }

      if (bad?.kind === 'divergent') {
        return fail('STIFF_DIVERGENCE', name(bad.i), `|${name(bad.i)}| exceeded ${divergence} at t=${t.toPrecision(6)} (divergent dynamics).`, two[bad.i]!);
      }

      if (bad !== null || err > 1) {
        rejected++;
        const factor = bad !== null ? 0.25 : Math.max(0.1, 0.9 * Math.pow(err, -0.25));
        h = hTry * factor;
        if (h < hMin) {
          if (bad?.kind === 'nonfinite') {
            return fail('NON_FINITE_STATE', name(bad.i), `${name(bad.i)} became non-finite at t=${t.toPrecision(6)}.`);
          }
          if (bad?.kind === 'negative') {
            return fail(
              'NEGATIVE_CONCENTRATION',
              name(bad.i),
              `${name(bad.i)} is driven below zero at t=${t.toPrecision(6)} even at the minimum step; the rate law consumes more than is present.`,
              two[bad.i]!,
            );
          }
          return fail('STIFF_DIVERGENCE', 'integrator', `Required step fell below hMin=${hMin} at t=${t.toPrecision(6)} (stiff or singular dynamics).`);
        }
        continue;
      }

      // Accept the more accurate two-half-step solution.
      t = landing ? tTarget : t + hTry;
      [y, two] = [two, y];
      accepted++;
      minStep = Math.min(minStep, hTry);
      maxStep = Math.max(maxStep, hTry);
      const grow = err === 0 ? 2 : Math.min(2, 0.9 * Math.pow(err, -0.2));
      h = Math.min(hMax, Math.max(hTry, landing ? h : hTry) * Math.max(1, grow));
    }
    ts.push(tTarget);
    ys.push(Array.from(y));
    outIndex++;
  }

  return {
    t: ts,
    y: ys,
    status: 'ok',
    acceptedSteps: accepted,
    rejectedSteps: rejected,
    minStep: Number.isFinite(minStep) ? minStep : 0,
    maxStep,
    failure: null,
  };
}
