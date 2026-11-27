import { describe, expect, it } from 'vitest';
import { COMPACT_REACTION_SCHEMA, isCompactReaction, normalizeReactionCompile, validateJson } from '../schema';
import { auditReactionNetwork, verifyNetwork } from '../solver';
import { HEXOKINASE_BROKEN, HEXOKINASE_COMPILE } from './fixtures';

type Full = typeof HEXOKINASE_COMPILE;

/** What a well-behaved on-device model returns for the glycolysis scenario in the compact contract. */
function toCompact(full: Full): Record<string, unknown> {
  const side = (ts: Array<{ species: string; coefficient: number }>) => ts.map((t) => (t.coefficient === 1 ? t.species : `${t.coefficient} ${t.species}`)).join(' + ');
  return {
    title: full.title,
    species: full.species.map((s) => ({ id: s.id, f: s.formula, z: s.charge, c0: s.initialConcentration, ...(s.fixed ? { fixed: true } : {}) })),
    reactions: full.reactions.map((r) => {
      const base = { id: r.id, eq: `${side(r.reactants)} ${r.rateLaw === 'mass_action' && r.kr > 0 ? '<=>' : '->'} ${side(r.products)}`, ...(r.exchange ? { x: true } : {}) };
      if (r.rateLaw === 'constant') return { ...base, law: 'const', k: r.v };
      if (r.rateLaw === 'mass_action') return { ...base, law: 'ma', k: r.kf, ...(r.kr ? { k2: r.kr } : {}) };
      return { ...base, law: 'mm', k: r.vmax, k2: r.km, s: r.substrate, ...(r.inhibitor ? { inh: r.inhibitor, ki: r.ki, mode: r.inhibitionMode } : {}) };
    }),
    tEnd: full.tEnd,
  };
}

describe('compact on-device contract', () => {
  const compact = toCompact(HEXOKINASE_COMPILE);

  it('is schema-valid and recognised as compact', () => {
    expect(validateJson(compact, COMPACT_REACTION_SCHEMA)).toEqual([]);
    expect(isCompactReaction(compact)).toBe(true);
    expect(isCompactReaction(HEXOKINASE_COMPILE)).toBe(false);
  });

  it('needs well under half the output of the full contract', () => {
    const ratio = JSON.stringify(compact).length / JSON.stringify(HEXOKINASE_COMPILE).length;
    expect(ratio).toBeLessThan(0.5);
  });

  it('produces exactly the same verified network as the full contract', () => {
    const a = normalizeReactionCompile(HEXOKINASE_COMPILE, 'x');
    const b = normalizeReactionCompile(compact, 'x');
    if (!a.ok || !b.ok) throw new Error('both must normalise');
    const strip = (n: typeof a.network) => ({ ...n, species: n.species.map(({ name: _n, ...s }) => s), reactions: n.reactions.map(({ name: _n, ...r }) => r), assumptions: undefined });
    expect(strip(b.network)).toEqual(strip(a.network));
    const va = verifyNetwork(a.network);
    const vb = verifyNetwork(b.network);
    expect(vb.isValid).toBe(true);
    expect(vb.audit.stoichiometricMatrix).toEqual(va.audit.stoichiometricMatrix);
    expect(vb.trajectory!.y).toEqual(va.trajectory!.y);
  });

  it('still catches the hallucinated proton with exact residuals', () => {
    const n = normalizeReactionCompile(toCompact(HEXOKINASE_BROKEN as Full), 'x');
    if (!n.ok) throw new Error('must normalise');
    expect(auditReactionNetwork(n.network).violations).toEqual([
      expect.objectContaining({ code: 'ELEMENT_IMBALANCE', target: 'HK', element: 'H', residual: -1 }),
      expect.objectContaining({ code: 'CHARGE_IMBALANCE', target: 'HK', element: 'charge', residual: -1 }),
    ]);
  });

  it('turns unparseable equations and ambiguous ids into repairable SCHEMA violations', () => {
    const bad = structuredClone(compact) as { species: Array<{ id: string }>; reactions: Array<{ eq: string }> };
    bad.reactions[1]!.eq = 'glc + atp g6p';
    bad.species[0]!.id = '2pg';
    const n = normalizeReactionCompile(bad, 'x');
    expect(n.ok).toBe(false);
    if (n.ok) return;
    expect(n.violations.map((v) => v.target)).toEqual(['$.species[0].id', '$.reactions[1].eq']);
    expect(n.violations.every((v) => v.code === 'SCHEMA')).toBe(true);
  });

  it('reports a missing Michaelis constant as an exact parameter violation', () => {
    const noKm = structuredClone(compact) as { reactions: Array<Record<string, unknown>> };
    delete noKm.reactions[1]!.k2;
    const n = normalizeReactionCompile(noKm, 'x');
    if (!n.ok) throw new Error('must normalise');
    expect(auditReactionNetwork(n.network).violations).toContainEqual(expect.objectContaining({ code: 'INVALID_PARAMETER', target: 'HK' }));
  });
});
