import { describe, expect, it } from 'vitest';
import { EXTERNAL_RESERVOIR } from '../system';
import { auditFluxNetwork, verifyNetwork } from '../solver';
import { SOIL_CARBON } from './fixtures';

describe('flux / compartment mass balance (ΔC = inflow − outflow − sink)', () => {
  it('closes a balanced forest carbon budget', () => {
    const a = auditFluxNetwork(SOIL_CARBON);
    expect(a.isValid).toBe(true);
    expect(a.poolResiduals).toEqual({ veg: 0, litter: 0, soil: 0 });
    expect(a.globalResidual).toBe(0);
    // Total carbon (pools + external reservoir) is the conserved moiety.
    expect(a.conservedMoieties).toEqual([{ veg: 1, litter: 1, soil: 1, [EXTERNAL_RESERVOIR]: 1 }]);
  });

  it('reports exact residuals when telemetry disagrees with the fluxes', () => {
    const net = structuredClone(SOIL_CARBON);
    net.observedAccumulation = { veg: 2, litter: 1.75, soil: 2 };
    const a = auditFluxNetwork(net);
    expect(a.isValid).toBe(false);
    expect(a.poolResiduals!.litter).toBeCloseTo(0.75, 12);
    expect(a.globalResidual).toBeCloseTo(-0.75, 12);
    expect(a.violations.map((v) => v.code)).toEqual(['POOL_IMBALANCE', 'GLOBAL_IMBALANCE']);
  });

  it('rejects physically meaningless fluxes', () => {
    const net = structuredClone(SOIL_CARBON);
    net.fluxes.push(
      { id: 'neg', from: 'veg', to: 'soil', law: { type: 'constant', rate: -1 } },
      { id: 'ghost', from: null, to: 'veg', law: { type: 'linear', k: 0.1 } },
      { id: 'self', from: 'soil', to: 'soil', law: { type: 'constant', rate: 1 } },
      { id: 'typo', from: 'vegg', to: 'soil', law: { type: 'constant', rate: 1 } },
    );
    const codes = auditFluxNetwork(net).violations.map((v) => `${v.code}:${v.target}`);
    expect(codes).toEqual(expect.arrayContaining(['INVALID_PARAMETER:neg', 'INVALID_PARAMETER:ghost', 'INVALID_PARAMETER:self', 'UNKNOWN_REFERENCE:typo']));
  });

  it('integrates the budget and conserves total carbon to machine precision', () => {
    const r = verifyNetwork(SOIL_CARBON);
    expect(r.isValid).toBe(true);
    const tr = r.trajectory!;
    for (const row of tr.y) expect(row.reduce((s, x) => s + x, 0)).toBeCloseTo(620, 9);
    expect(tr.steadyState!.moietyDrift).toBeLessThan(1e-12);
    // Linear donor-controlled compartments are stable.
    expect(tr.steadyState!.stability).toBe('stable');
  });
});
