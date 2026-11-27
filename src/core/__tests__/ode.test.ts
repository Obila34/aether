import { describe, expect, it } from 'vitest';
import { integrateRk4, rk4Fixed } from '../ode';
import { simulate, verifyNetwork } from '../solver';
import { normalizeReactionCompile } from '../schema';
import type { ReactionNetwork } from '../types';
import { HEXOKINASE_COMPILE, simpleNetwork } from './fixtures';

const decay = (_t: number, y: Float64Array, d: Float64Array) => {
  d[0] = -y[0]!;
};

describe('RK4 integrator', () => {
  it('is 4th-order accurate (error ratio ≈ 16 when h halves)', () => {
    const exact = Math.exp(-1);
    const e1 = Math.abs(rk4Fixed(decay, [1], 1, 10)[0]! - exact);
    const e2 = Math.abs(rk4Fixed(decay, [1], 1, 20)[0]! - exact);
    const order = Math.log2(e1 / e2);
    expect(order).toBeGreaterThan(3.9);
    expect(order).toBeLessThan(4.1);
  });

  it('adaptive integration matches exp(−t) to tolerance on the output grid', () => {
    const r = integrateRk4(decay, [1], { tEnd: 5, hMax: 0.5, outputInterval: 0.25 });
    expect(r.status).toBe('ok');
    expect(r.t).toHaveLength(21);
    r.t.forEach((t, k) => expect(Math.abs(r.y[k]![0]! - Math.exp(-t))).toBeLessThan(1e-7));
  });

  it('conserves harmonic-oscillator energy closely', () => {
    const osc = (_t: number, y: Float64Array, d: Float64Array) => {
      d[0] = y[1]!;
      d[1] = -y[0]!;
    };
    const r = integrateRk4(osc, [1, 0], { tEnd: 20, hMax: 0.1, outputInterval: 1, nonNegative: [false, false] });
    const energy = r.y.map(([x, v]) => x! * x! + v! * v!);
    expect(Math.max(...energy.map((e) => Math.abs(e - 1)))).toBeLessThan(1e-6);
  });

  it('is bit-for-bit deterministic', () => {
    const a = integrateRk4(decay, [3], { tEnd: 7, hMax: 0.3, outputInterval: 0.5 });
    const b = integrateRk4(decay, [3], { tEnd: 7, hMax: 0.3, outputInterval: 0.5 });
    expect(a).toEqual(b);
  });

  it('flags a negative concentration instead of silently returning it', () => {
    // Zero-order drain of 1 mM/min from 1 mM: physically A hits 0 at t = 1, then the law is invalid.
    const drain = (_t: number, _y: Float64Array, d: Float64Array) => {
      d[0] = -1;
    };
    const r = integrateRk4(drain, [1], { tEnd: 2, hMax: 0.1, outputInterval: 0.1, variables: ['A'] });
    expect(r.status).toBe('failed');
    expect(r.failure).toMatchObject({ code: 'NEGATIVE_CONCENTRATION', target: 'A' });
    expect(r.t.at(-1)!).toBeLessThanOrEqual(1);
  });

  it('flags non-finite states', () => {
    const nan = (t: number, _y: Float64Array, d: Float64Array) => {
      d[0] = t > 0.5 ? NaN : 1;
    };
    expect(integrateRk4(nan, [1], { tEnd: 1, hMax: 0.1, outputInterval: 0.1 }).failure?.code).toBe('NON_FINITE_STATE');
  });

  it('flags finite-time blow-up (y′ = y², y(0)=1 diverges at t = 1)', () => {
    const blow = (_t: number, y: Float64Array, d: Float64Array) => {
      d[0] = y[0]! * y[0]!;
    };
    expect(integrateRk4(blow, [1], { tEnd: 2, hMax: 0.05, outputInterval: 0.05 }).failure?.code).toBe('STIFF_DIVERGENCE');
  });

  it('stops on step-budget exhaustion for stiff systems', () => {
    const stiff = (_t: number, y: Float64Array, d: Float64Array) => {
      d[0] = -1e6 * (y[0]! - 1);
    };
    const r = integrateRk4(stiff, [0], { tEnd: 100, hMax: 1, outputInterval: 10, maxSteps: 500 });
    expect(r.failure?.code).toBe('STIFF_DIVERGENCE');
  });
});

describe('kinetic simulation', () => {
  it('first-order A → B follows A(t) = A0·e^(−kt)', () => {
    const net = simpleNetwork();
    net.reactions[0]!.rateLaw = { type: 'mass_action', kf: 0.3, kr: 0 };
    const tr = simulate(net);
    tr.t.forEach((t, k) => expect(tr.y[k]![0]!).toBeCloseTo(Math.exp(-0.3 * t), 7));
  });

  it('reversible A ⇌ B reaches B/A = kf/kr with a single negative eigenvalue −(kf+kr)', () => {
    const tr = simulate(simpleNetwork());
    const ss = tr.steadyState!;
    expect(ss.final.B! / ss.final.A!).toBeCloseTo(2, 9);
    expect(ss.isSteady).toBe(true);
    expect(ss.stability).toBe('stable');
    const nonzero = ss.eigenvalues!.filter((e) => Math.abs(e.re) > 1e-6);
    expect(nonzero).toHaveLength(1);
    expect(nonzero[0]!.re).toBeCloseTo(-1.5, 6);
    expect(ss.moietyDrift).toBeLessThan(1e-12);
  });

  it('Michaelis–Menten S → P obeys the integrated rate law Km·ln(S0/S) + (S0 − S) = Vmax·t', () => {
    const net: ReactionNetwork = {
      ...simpleNetwork(),
      species: [
        { id: 'S', formula: 'C6H12O6', charge: 0, initialConcentration: 10 },
        { id: 'P', formula: 'C6H12O6', charge: 0, initialConcentration: 0 },
      ],
      reactions: [{ id: 'E', reactants: [{ species: 'S', coefficient: 1 }], products: [{ species: 'P', coefficient: 1 }], rateLaw: { type: 'michaelis_menten', vmax: 1, km: 2, substrate: 'S' } }],
      simulation: { tEnd: 8, outputInterval: 0.5 },
    };
    const tr = simulate(net);
    tr.t.forEach((t, k) => {
      const s = tr.y[k]![0]!;
      expect(2 * Math.log(10 / s) + (10 - s)).toBeCloseTo(1 * t, 6);
    });
  });

  it('competitive inhibition slows hexokinase flux', () => {
    const base = normalizeReactionCompile(HEXOKINASE_COMPILE, 'hk');
    if (!base.ok) throw new Error();
    const inhibited = simulate(base.network);
    const free = structuredClone(base.network);
    free.species.find((s) => s.id === 'dg2')!.initialConcentration = 0;
    const uninhibited = simulate(free);
    const glc = (tr: ReturnType<typeof simulate>) => tr.steadyState!.final.glc!;
    expect(glc(inhibited)).toBeGreaterThan(glc(uninhibited));
  });

  it('autocatalysis is flagged as an unstable eigenvalue (warning; error in strict mode)', () => {
    const net: ReactionNetwork = {
      kind: 'reaction',
      id: 'auto',
      title: 'A + X → 2X with buffered A',
      species: [
        { id: 'A', formula: 'C5H5N5', charge: 0, initialConcentration: 1, fixed: true },
        { id: 'X', formula: 'C5H5N5', charge: 0, initialConcentration: 0.01 },
      ],
      reactions: [{ id: 'auto', reactants: [{ species: 'A', coefficient: 1 }, { species: 'X', coefficient: 1 }], products: [{ species: 'X', coefficient: 2 }], rateLaw: { type: 'mass_action', kf: 0.5, kr: 0 } }],
      simulation: { tEnd: 2 },
    };
    const lax = verifyNetwork(net, { strictConservationMode: false });
    expect(lax.trajectory!.steadyState!.stability).toBe('unstable');
    expect(lax.trajectory!.steadyState!.maxRealEigenvalue).toBeCloseTo(0.5, 5);
    expect(lax.violations).toContainEqual(expect.objectContaining({ code: 'UNSTABLE_EIGENVALUE', severity: 'warning' }));
    expect(lax.isValid).toBe(true);
    expect(verifyNetwork(net, { strictConservationMode: true }).isValid).toBe(false);
  });

  it('full hexokinase network verifies, is deterministic, and preserves the adenylate pool', () => {
    const n = normalizeReactionCompile(HEXOKINASE_COMPILE, 'hk');
    if (!n.ok) throw new Error();
    const a = verifyNetwork(n.network);
    const b = verifyNetwork(n.network);
    expect(a.isValid).toBe(true);
    expect(a.trajectory!.y).toEqual(b.trajectory!.y);
    const iAtp = a.trajectory!.variables.indexOf('atp');
    const iAdp = a.trajectory!.variables.indexOf('adp');
    for (const row of a.trajectory!.y) expect(row[iAtp]! + row[iAdp]!).toBeCloseTo(3.5, 10);
    expect(a.trajectory!.steadyState!.moietyDrift).toBeLessThan(1e-9);
    expect(a.trajectory!.y.flat().every((x) => x >= -1e-9)).toBe(true);
  });

  it('hypoxic ATP crash: element-balanced but kinetically impossible network is blocked dynamically', () => {
    const n = normalizeReactionCompile(HEXOKINASE_COMPILE, 'hk');
    if (!n.ok) throw new Error();
    const net = structuredClone(n.network);
    const syn = net.reactions.find((r) => r.id === 'ATPsyn')!;
    if (syn.rateLaw.type !== 'michaelis_menten') throw new Error();
    syn.rateLaw.vmax = 0.3; // regeneration below hexokinase demand; HK's rate law ignores ATP
    const r = verifyNetwork(net);
    expect(r.audit.isValid).toBe(true);
    expect(r.isValid).toBe(false);
    expect(r.violations[0]).toMatchObject({ code: 'NEGATIVE_CONCENTRATION', target: 'atp' });
  });

  it('a mass-balanced network with an impossible rate law is caught dynamically', () => {
    // Balanced A → B, but a constant 5 mM/min flux drains 1 mM of A in 0.2 min.
    const net = simpleNetwork({ simulation: { tEnd: 1 } });
    net.reactions[0]!.rateLaw = { type: 'constant', v: 5 };
    const r = verifyNetwork(net);
    expect(r.audit.isValid).toBe(true);
    expect(r.isValid).toBe(false);
    expect(r.violations[0]).toMatchObject({ code: 'NEGATIVE_CONCENTRATION', target: 'A' });
  });
});
