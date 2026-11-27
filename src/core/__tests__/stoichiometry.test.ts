import { describe, expect, it } from 'vitest';
import { normalizeReactionCompile } from '../schema';
import { auditEquation, auditReactionNetwork } from '../solver';
import type { ReactionNetwork } from '../types';
import { HEXOKINASE_BROKEN, HEXOKINASE_COMPILE, simpleNetwork } from './fixtures';

const hexokinase = (): ReactionNetwork => {
  const n = normalizeReactionCompile(HEXOKINASE_COMPILE, 'hk');
  if (!n.ok) throw new Error(JSON.stringify(n.violations));
  return n.network;
};

describe('element & charge balance (E·S = 0)', () => {
  it('accepts aerobic glucose oxidation', () => {
    const a = auditEquation('C6H12O6 + 6 O2 -> 6 CO2 + 6 H2O');
    expect(a.isValid).toBe(true);
    expect(a.elementResiduals.R1).toEqual({ C: 0, H: 0, O: 0, charge: 0 });
    expect(a.massResiduals.R1).toBe(0);
  });

  it('reports exact per-element residuals for unbalanced glucose oxidation', () => {
    const a = auditEquation('C6H12O6 + O2 -> CO2 + H2O');
    expect(a.isValid).toBe(false);
    expect(a.elementResiduals.R1).toEqual({ C: -5, H: -10, O: -5, charge: 0 });
    const byElement = Object.fromEntries(a.violations.map((v) => [v.element, v.residual]));
    expect(byElement).toEqual({ C: -5, H: -10, O: -5 });
    // Σ νᵢ·Mᵢ = −5·12.011 − 10·1.008 − 5·15.999 = −150.13 Da
    expect(a.massResiduals.R1).toBeCloseTo(-150.13, 6);
  });

  it('detects charge imbalance in ATP hydrolysis written without the proton', () => {
    // ATP⁴⁻ + H2O → ADP³⁻ + HPO4²⁻ + H⁺ is balanced; dropping H⁺ breaks both H and charge.
    expect(auditEquation('C10H12N5O13P3^4- + H2O -> C10H12N5O10P2^3- + HPO4^2- + H+').isValid).toBe(true);
    const bad = auditEquation('C10H12N5O13P3^4- + H2O -> C10H12N5O10P2^3- + HPO4^2-');
    expect(bad.elementResiduals.R1).toMatchObject({ H: -1, charge: -1 });
    expect(bad.violations.map((v) => v.code).sort()).toEqual(['CHARGE_IMBALANCE', 'ELEMENT_IMBALANCE']);
  });

  it('handles fractional coefficients within epsilon', () => {
    expect(auditEquation('H2 + 1/2 O2 -> H2O').isValid).toBe(true);
    expect(auditEquation('0.1 C10H22 + 1.55 O2 -> CO2 + 1.1 H2O').isValid).toBe(true);
  });

  it('builds the exact stoichiometric matrix for the hexokinase network', () => {
    const a = auditReactionNetwork(hexokinase());
    expect(a.isValid).toBe(true);
    expect(a.speciesOrder).toEqual(['glc', 'atp', 'adp', 'g6p', 'f6p', 'pi', 'h', 'h2o', 'dg2']);
    expect(a.reactionOrder).toEqual(['GLCt', 'HK', 'PGI', 'ATPsyn', 'F6Pex']);
    expect(a.stoichiometricMatrix).toEqual([
      [1, -1, 0, 0, 0], // glc
      [0, -1, 0, 1, 0], // atp
      [0, 1, 0, -1, 0], // adp
      [0, 1, -1, 0, 0], // g6p
      [0, 0, 1, 0, -1], // f6p
      [0, 0, 0, -1, 0], // pi
      [0, 1, 0, -1, 0], // h
      [0, 0, 0, 1, 0], // h2o
      [0, 0, 0, 0, 0], // dg2
    ]);
    expect(a.elements).toEqual(['C', 'H', 'N', 'O', 'P', 'charge']);
    // Exchange reactions are exempt and therefore absent from the residual table.
    expect(Object.keys(a.elementResiduals)).toEqual(['HK', 'PGI', 'ATPsyn']);
    for (const res of Object.values(a.elementResiduals)) expect(Object.values(res).every((x) => x === 0)).toBe(true);
    // Adenylate pool (ATP + ADP) and the untouched inhibitor are the conserved moieties.
    expect(a.conservedMoieties).toEqual(expect.arrayContaining([{ atp: 1, adp: 1 }, { dg2: 1 }]));
    expect(a.conservedMoieties).toHaveLength(2);
  });

  it('pinpoints the hallucinated proton omission', () => {
    const n = normalizeReactionCompile(HEXOKINASE_BROKEN, 'hk');
    if (!n.ok) throw new Error('fixture must be schema-valid');
    const a = auditReactionNetwork(n.network);
    expect(a.isValid).toBe(false);
    expect(a.violations).toEqual([
      expect.objectContaining({ code: 'ELEMENT_IMBALANCE', target: 'HK', element: 'H', residual: -1 }),
      expect.objectContaining({ code: 'CHARGE_IMBALANCE', target: 'HK', element: 'charge', residual: -1 }),
    ]);
  });

  it('only declared exchange reactions may break balance', () => {
    const net = simpleNetwork({
      reactions: [{ id: 'leak', reactants: [{ species: 'A', coefficient: 1 }], products: [], rateLaw: { type: 'mass_action', kf: 1, kr: 0 } }],
    });
    expect(auditReactionNetwork(net).isValid).toBe(false);
    net.reactions[0]!.exchange = true;
    expect(auditReactionNetwork(net).isValid).toBe(true);
  });
});

describe('structural validation', () => {
  it('flags unknown references, duplicates, bad formulas and parameter domains', () => {
    const net = simpleNetwork({
      species: [
        { id: 'A', formula: 'C6H12O6', charge: 0, initialConcentration: -1 },
        { id: 'A', formula: 'Qq', charge: 0, initialConcentration: 1 },
      ],
      reactions: [
        { id: 'r', reactants: [{ species: 'A', coefficient: 1 }], products: [{ species: 'Z', coefficient: 1 }], rateLaw: { type: 'michaelis_menten', vmax: 1, km: 0, substrate: 'A' } },
      ],
    });
    const codes = auditReactionNetwork(net).violations.map((v) => v.code);
    expect(codes).toEqual(expect.arrayContaining(['DUPLICATE_ID', 'NEGATIVE_INITIAL', 'INVALID_FORMULA', 'UNKNOWN_REFERENCE', 'INVALID_PARAMETER']));
  });

  it('flags formula/charge disagreement', () => {
    const net = simpleNetwork();
    net.species[0]!.formula = 'C6H12O6^-';
    expect(auditReactionNetwork(net).violations).toContainEqual(expect.objectContaining({ code: 'CHARGE_IMBALANCE', target: 'A', residual: 1 }));
  });

  it('rejects invalid simulation horizons', () => {
    const net = simpleNetwork({ simulation: { tEnd: 0 } });
    expect(auditReactionNetwork(net).violations).toContainEqual(expect.objectContaining({ code: 'INVALID_PARAMETER', target: 'simulation.tEnd' }));
  });

  it('strict mode promotes warnings to errors', () => {
    const net = simpleNetwork();
    net.reactions[0]!.rateLaw = { type: 'mass_action', kf: 0, kr: 0 };
    expect(auditReactionNetwork(net, { strict: false }).isValid).toBe(true);
    expect(auditReactionNetwork(net, { strict: true }).isValid).toBe(false);
  });
});

describe('thermodynamic consistency (Wegscheider)', () => {
  const triangle = (k3f: number, k3r: number): ReactionNetwork => ({
    kind: 'reaction',
    id: 'tri',
    title: 'A ⇌ B ⇌ C ⇌ A',
    species: ['A', 'B', 'C'].map((id) => ({ id, formula: 'C3H6O3', charge: 0, initialConcentration: 1 })),
    reactions: [
      { id: 'r1', reactants: [{ species: 'A', coefficient: 1 }], products: [{ species: 'B', coefficient: 1 }], rateLaw: { type: 'mass_action', kf: 2, kr: 1 } },
      { id: 'r2', reactants: [{ species: 'B', coefficient: 1 }], products: [{ species: 'C', coefficient: 1 }], rateLaw: { type: 'mass_action', kf: 3, kr: 1 } },
      { id: 'r3', reactants: [{ species: 'C', coefficient: 1 }], products: [{ species: 'A', coefficient: 1 }], rateLaw: { type: 'mass_action', kf: k3f, kr: k3r } },
    ],
    simulation: { tEnd: 10 },
  });

  it('accepts a cycle whose equilibrium constants multiply to 1', () => {
    expect(auditReactionNetwork(triangle(1, 6)).isValid).toBe(true); // 2·3·(1/6) = 1
  });

  it('rejects a perpetual-motion cycle with the exact log residual', () => {
    const a = auditReactionNetwork(triangle(1, 1)); // 2·3·1 = 6 ≠ 1
    const v = a.violations.find((x) => x.code === 'THERMODYNAMIC_CYCLE');
    expect(v).toBeDefined();
    expect(Math.abs(v!.residual!)).toBeCloseTo(Math.log(6), 12);
  });
});
