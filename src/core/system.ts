/**
 * Lowers a validated network (reaction or flux) into one canonical dynamical system
 *   dx/dt = S' · v(x)
 * where S' is the stoichiometric matrix with rows of clamped (fixed) variables zeroed.
 * Both families then share the same RK4 integrator, Jacobian, eigen-analysis and
 * conserved-moiety integrity checks.
 */

import type { FluxNetwork, RateLaw, ReactionNetwork, ReactionOrFluxNetwork } from './types';
import { zeros, type Matrix } from './linalg';

/** Synthetic variable that accumulates everything crossing a flux network's boundary. */
export const EXTERNAL_RESERVOIR = '__external__';

export interface DynamicalSystem {
  variables: string[];
  processes: string[];
  /** Full stoichiometric matrix (variables × processes). */
  S: Matrix;
  /** S with rows of fixed variables zeroed — the matrix that actually drives dx/dt. */
  effectiveS: Matrix;
  x0: Float64Array;
  /** Variables that must stay ≥ 0 (concentrations, stocks). The external reservoir is exempt. */
  nonNegative: boolean[];
  fixed: boolean[];
  /** Evaluate process rates v(x) into `out`. */
  rates(x: Float64Array, out: Float64Array): void;
  /** dx/dt = S'·v(x). */
  rhs(t: number, x: Float64Array, dxdt: Float64Array): void;
}

function powInt(base: number, exp: number): number {
  if (Number.isInteger(exp)) {
    let r = 1;
    for (let i = 0; i < exp; i++) r *= base;
    return r;
  }
  // Fractional orders are only defined on the non-negative orthant.
  return Math.pow(Math.max(0, base), exp);
}

function finalize(
  variables: string[],
  processes: string[],
  S: Matrix,
  x0: number[],
  nonNegative: boolean[],
  fixed: boolean[],
  rates: (x: Float64Array, out: Float64Array) => void,
): DynamicalSystem {
  const effectiveS = S.map((row, i) => (fixed[i] ? row.map(() => 0) : row.slice()));
  // Sparse column representation for a fast rhs.
  const cols: Array<Array<[number, number]>> = processes.map(() => []);
  effectiveS.forEach((row, i) =>
    row.forEach((v, j) => {
      if (v !== 0) cols[j]!.push([i, v]);
    }),
  );
  const v = new Float64Array(processes.length);
  return {
    variables,
    processes,
    S,
    effectiveS,
    x0: Float64Array.from(x0),
    nonNegative,
    fixed,
    rates,
    rhs(_t, x, dxdt) {
      dxdt.fill(0);
      rates(x, v);
      for (let j = 0; j < cols.length; j++) {
        const vj = v[j]!;
        if (vj === 0) continue;
        for (const [i, s] of cols[j]!) dxdt[i]! += s * vj;
      }
    },
  };
}

export function buildReactionSystem(net: ReactionNetwork): DynamicalSystem {
  const variables = net.species.map((s) => s.id);
  const idx = new Map(variables.map((id, i) => [id, i]));
  const processes = net.reactions.map((r) => r.id);
  const S = zeros(variables.length, processes.length);
  net.reactions.forEach((r, j) => {
    for (const t of r.reactants) S[idx.get(t.species)!]![j]! -= t.coefficient;
    for (const t of r.products) S[idx.get(t.species)!]![j]! += t.coefficient;
  });

  type Term = [number, number];
  const compiled = net.reactions.map((r) => {
    const reac: Term[] = r.reactants.map((t) => [idx.get(t.species)!, t.coefficient]);
    const prod: Term[] = r.products.map((t) => [idx.get(t.species)!, t.coefficient]);
    return { law: r.rateLaw, reac, prod };
  });

  const rateOf = (law: RateLaw, reac: Term[], prod: Term[], x: Float64Array): number => {
    switch (law.type) {
      case 'mass_action': {
        let fwd = law.kf;
        for (const [i, nu] of reac) fwd *= powInt(x[i]!, nu);
        let rev = 0;
        if (law.kr > 0) {
          rev = law.kr;
          for (const [i, nu] of prod) rev *= powInt(x[i]!, nu);
        }
        return fwd - rev;
      }
      case 'michaelis_menten': {
        const s = Math.max(0, x[idx.get(law.substrate)!]!);
        let vmax = law.vmax;
        let km = law.km;
        let sFactor = 1;
        if (law.inhibitor) {
          const iConc = Math.max(0, x[idx.get(law.inhibitor.species)!]!);
          const alpha = 1 + iConc / law.inhibitor.ki;
          if (law.inhibitor.mode === 'competitive') km *= alpha;
          else if (law.inhibitor.mode === 'noncompetitive') vmax /= alpha;
          else sFactor = alpha; // uncompetitive: v = Vmax·S / (Km + α·S)
        }
        const denom = km + sFactor * s;
        return denom > 0 ? (vmax * s) / denom : 0;
      }
      case 'constant':
        return law.v;
    }
  };

  return finalize(
    variables,
    processes,
    S,
    net.species.map((s) => s.initialConcentration),
    net.species.map(() => true),
    net.species.map((s) => s.fixed === true),
    (x, out) => {
      for (let j = 0; j < compiled.length; j++) {
        const c = compiled[j]!;
        out[j] = rateOf(c.law, c.reac, c.prod, x);
      }
    },
  );
}

export function buildFluxSystem(net: FluxNetwork): DynamicalSystem {
  const variables = [...net.pools.map((p) => p.id), EXTERNAL_RESERVOIR];
  const idx = new Map(variables.map((id, i) => [id, i]));
  const ext = variables.length - 1;
  const processes = net.fluxes.map((f) => f.id);
  const S = zeros(variables.length, processes.length);
  const compiled = net.fluxes.map((f, j) => {
    const from = f.from === null ? ext : idx.get(f.from)!;
    const to = f.to === null ? ext : idx.get(f.to)!;
    S[from]![j]! -= 1;
    S[to]![j]! += 1;
    return { law: f.law, from };
  });
  return finalize(
    variables,
    processes,
    S,
    [...net.pools.map((p) => p.stock), 0],
    variables.map((_, i) => i !== ext),
    variables.map(() => false),
    (x, out) => {
      for (let j = 0; j < compiled.length; j++) {
        const c = compiled[j]!;
        out[j] = c.law.type === 'constant' ? c.law.rate : c.law.k * Math.max(0, x[c.from]!);
      }
    },
  );
}

export function buildSystem(net: ReactionOrFluxNetwork): DynamicalSystem {
  return net.kind === 'reaction' ? buildReactionSystem(net) : buildFluxSystem(net);
}

/** Central-difference Jacobian ∂(dx/dt)/∂x at state x. */
export function jacobian(sys: DynamicalSystem, x: Float64Array): Matrix {
  const n = x.length;
  const J = zeros(n, n);
  const xp = Float64Array.from(x);
  const fp = new Float64Array(n);
  const fm = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const h = 1e-6 * Math.max(Math.abs(x[j]!), 1e-3);
    const orig = xp[j]!;
    xp[j] = orig + h;
    sys.rhs(0, xp, fp);
    xp[j] = orig - h;
    sys.rhs(0, xp, fm);
    xp[j] = orig;
    for (let i = 0; i < n; i++) J[i]![j] = (fp[i]! - fm[i]!) / (2 * h);
  }
  return J;
}
