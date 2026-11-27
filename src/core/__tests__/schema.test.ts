import { describe, expect, it } from 'vitest';
import {
  FLUX_COMPILE_SCHEMA,
  normalizeFluxCompile,
  normalizeReactionCompile,
  parseModelJson,
  REACTION_COMPILE_SCHEMA,
  SYNTHESIS_SCHEMA,
  validateJson,
} from '../schema';
import { HEXOKINASE_COMPILE, SOIL_CARBON, SOIL_CARBON_COMPILE, SYNTHESIS_OK } from './fixtures';

describe('structured-output contracts', () => {
  it('fixtures conform to their schemas', () => {
    expect(validateJson(HEXOKINASE_COMPILE, REACTION_COMPILE_SCHEMA)).toEqual([]);
    expect(validateJson(SOIL_CARBON_COMPILE, FLUX_COMPILE_SCHEMA)).toEqual([]);
    expect(validateJson(SYNTHESIS_OK, SYNTHESIS_SCHEMA)).toEqual([]);
  });

  it('reports precise JSON paths for violations', () => {
    const bad = structuredClone(HEXOKINASE_COMPILE) as Record<string, unknown> & typeof HEXOKINASE_COMPILE;
    (bad.species[0] as Record<string, unknown>).charge = 0.5;
    (bad.reactions[1] as Record<string, unknown>).rateLaw = 'hill';
    delete (bad as Record<string, unknown>).tEnd;
    (bad as Record<string, unknown>).hallucinated = true;
    const paths = validateJson(bad, REACTION_COMPILE_SCHEMA).map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['$.species[0].charge', '$.reactions[1].rateLaw', '$.tEnd', '$.hallucinated']));
  });

  it('parses fenced or prose-wrapped model output', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseModelJson('Sure! Here it is: {"a":2} hope that helps')).toEqual({ ok: true, value: { a: 2 } });
    expect(parseModelJson('no json here').ok).toBe(false);
    expect(parseModelJson('{"a":').ok).toBe(false);
  });

  it('normalises the flat reaction schema into the domain model', () => {
    const n = normalizeReactionCompile(HEXOKINASE_COMPILE, 'hk');
    expect(n.ok).toBe(true);
    if (!n.ok) return;
    const hk = n.network.reactions.find((r) => r.id === 'HK')!;
    expect(hk.rateLaw).toEqual({ type: 'michaelis_menten', vmax: 0.6, km: 0.1, substrate: 'glc', inhibitor: { species: 'dg2', ki: 0.5, mode: 'competitive' } });
    expect(n.network.reactions.find((r) => r.id === 'GLCt')).toMatchObject({ exchange: true, rateLaw: { type: 'constant', v: 0.2 } });
    expect(n.network.species.find((s) => s.id === 'h')!.fixed).toBe(true);
  });

  it('maps the EXTERNAL sentinel to null endpoints', () => {
    const n = normalizeFluxCompile(SOIL_CARBON_COMPILE, 'soil');
    expect(n.ok).toBe(true);
    if (n.ok) {
      expect(n.network.fluxes).toEqual(SOIL_CARBON.fluxes);
      expect(n.network.observedAccumulation).toEqual(SOIL_CARBON.observedAccumulation);
    }
  });

  it('returns SCHEMA violations instead of throwing', () => {
    const n = normalizeReactionCompile({ title: 1 }, 'x');
    expect(n.ok).toBe(false);
    if (!n.ok) expect(n.violations.every((v) => v.code === 'SCHEMA' && v.severity === 'error')).toBe(true);
  });
});
