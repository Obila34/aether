/**
 * Single source of truth for every structured-output contract.
 *
 * The schemas are plain JSON Schema (draft-2020 subset). The same object is:
 *   • passed verbatim to Chrome's Prompt API as `onDeviceParams.promptOptions.responseConstraint`,
 *   • converted to Firebase `Schema.*` builders for the cloud `generationConfig.responseSchema`
 *     (see src/firebase/aiEngines.ts),
 *   • enforced again here at runtime — model output is never trusted because a schema was sent.
 *
 * The shapes are deliberately flat (no unions, sentinel strings instead of null endpoints)
 * because small on-device models follow flat schemas far more reliably.
 */

import type {
  Flux,
  FluxNetwork,
  InhibitionMode,
  RateLaw,
  Reaction,
  ReactionNetwork,
  StoichTerm,
  Violation,
} from './types';
import { parseReactionEquation, type ParsedEquation } from './formula';

export type JsonSchema =
  | { type: 'object'; properties: Record<string, JsonSchema>; required?: string[]; description?: string; additionalProperties?: false }
  | { type: 'array'; items: JsonSchema; minItems?: number; maxItems?: number; description?: string }
  | { type: 'string'; enum?: string[]; description?: string }
  | { type: 'number'; description?: string; minimum?: number }
  | { type: 'integer'; description?: string; minimum?: number }
  | { type: 'boolean'; description?: string };

const obj = (properties: Record<string, JsonSchema>, required: string[], description?: string): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
  ...(description ? { description } : {}),
});
const str = (description?: string): JsonSchema => ({ type: 'string', ...(description ? { description } : {}) });
const num = (description?: string): JsonSchema => ({ type: 'number', ...(description ? { description } : {}) });
const int = (description?: string): JsonSchema => ({ type: 'integer', ...(description ? { description } : {}) });
const bool = (description?: string): JsonSchema => ({ type: 'boolean', ...(description ? { description } : {}) });
const arr = (items: JsonSchema, opts: { min?: number; max?: number; description?: string } = {}): JsonSchema => ({
  type: 'array',
  items,
  ...(opts.min !== undefined ? { minItems: opts.min } : {}),
  ...(opts.max !== undefined ? { maxItems: opts.max } : {}),
  ...(opts.description ? { description: opts.description } : {}),
});
const enm = (values: string[], description?: string): JsonSchema => ({ type: 'string', enum: values, ...(description ? { description } : {}) });

/** Sentinel used by flux schemas for "outside the system boundary". */
export const EXTERNAL = 'EXTERNAL';

const term = obj({ species: str('Species id'), coefficient: num('Stoichiometric coefficient > 0') }, ['species', 'coefficient']);

export const REACTION_COMPILE_SCHEMA: JsonSchema = obj(
  {
    title: str('Short title of the modelled system'),
    species: arr(
      obj(
        {
          id: str('Unique snake_case id'),
          name: str('Common name'),
          formula: str('Molecular formula, e.g. C6H12O6; use ^ for charge e.g. HPO4^2-'),
          charge: int('Net integer charge'),
          initialConcentration: num('Initial concentration in mM, >= 0'),
          fixed: bool('true if buffered/clamped at its initial value'),
        },
        ['id', 'name', 'formula', 'charge', 'initialConcentration', 'fixed'],
      ),
      { min: 1, max: 40 },
    ),
    reactions: arr(
      obj(
        {
          id: str('Unique id, e.g. R1'),
          name: str('Enzyme or process name'),
          reactants: arr(term, { max: 8 }),
          products: arr(term, { max: 8 }),
          exchange: bool('true ONLY for boundary uptake/secretion that intentionally crosses the system boundary'),
          rateLaw: enm(['mass_action', 'michaelis_menten', 'constant']),
          kf: num('mass_action forward constant'),
          kr: num('mass_action reverse constant, 0 if irreversible'),
          vmax: num('michaelis_menten Vmax in mM/min'),
          km: num('michaelis_menten Km in mM'),
          substrate: str('michaelis_menten substrate species id'),
          inhibitor: str('inhibitor species id, or empty string'),
          ki: num('inhibition constant in mM, 0 if none'),
          inhibitionMode: enm(['none', 'competitive', 'noncompetitive', 'uncompetitive']),
          v: num('constant flux in mM/min'),
        },
        ['id', 'name', 'reactants', 'products', 'exchange', 'rateLaw', 'kf', 'kr', 'vmax', 'km', 'substrate', 'inhibitor', 'ki', 'inhibitionMode', 'v'],
      ),
      { min: 1, max: 40 },
    ),
    tEnd: num('Simulation horizon in minutes'),
    assumptions: arr(str(), { max: 8 }),
  },
  ['title', 'species', 'reactions', 'tEnd', 'assumptions'],
  'A mass- and charge-balanced biochemical reaction network',
);

export const FLUX_COMPILE_SCHEMA: JsonSchema = obj(
  {
    title: str(),
    currency: str('Conserved quantity tracked, e.g. C, N, H2O'),
    unit: str('Unit of stocks, e.g. kgC/ha'),
    pools: arr(obj({ id: str(), name: str(), stock: num('Stock at t=0, >= 0') }, ['id', 'name', 'stock']), { min: 1, max: 40 }),
    fluxes: arr(
      obj(
        {
          id: str(),
          from: str(`Source pool id or "${EXTERNAL}"`),
          to: str(`Destination pool id or "${EXTERNAL}"`),
          law: enm(['constant', 'linear']),
          rate: num('constant: rate per minute, >= 0'),
          k: num('linear: fraction of source stock per minute, >= 0'),
        },
        ['id', 'from', 'to', 'law', 'rate', 'k'],
      ),
      { min: 1, max: 80 },
    ),
    observedAccumulation: arr(obj({ pool: str(), rate: num('Measured dStock/dt per minute') }, ['pool', 'rate']), { max: 40 }),
    tEnd: num('Simulation horizon in minutes'),
    assumptions: arr(str(), { max: 8 }),
  },
  ['title', 'currency', 'unit', 'pools', 'fluxes', 'observedAccumulation', 'tEnd', 'assumptions'],
  'A closed-budget compartment (flux) network',
);

export const SYNTHESIS_SCHEMA: JsonSchema = obj(
  {
    summary: str('Two-sentence mechanistic summary'),
    mechanisticInsights: arr(
      obj({ claim: str(), basis: str('Which verified quantity supports it'), confidence: enm(['low', 'medium', 'high']) }, ['claim', 'basis', 'confidence']),
      { max: 8 },
    ),
    protocols: arr(
      obj(
        {
          title: str(),
          objective: str(),
          steps: arr(str(), { max: 12 }),
          readouts: arr(str(), { max: 6 }),
          expectedOutcome: str('Quantitative prediction referencing the verified steady state'),
        },
        ['title', 'objective', 'steps', 'readouts', 'expectedOutcome'],
      ),
      { max: 4 },
    ),
    crossReferences: arr(obj({ topic: str(), relevance: str() }, ['topic', 'relevance']), { max: 8 }),
    risks: arr(str(), { max: 6 }),
  },
  ['summary', 'mechanisticInsights', 'protocols', 'crossReferences', 'risks'],
);

// ───────────────────────────── Runtime validation ─────────────────────────────

export interface SchemaIssue {
  path: string;
  message: string;
}

export function validateJson(value: unknown, schema: JsonSchema, path = '$'): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const walk = (v: unknown, s: JsonSchema, p: string): void => {
    switch (s.type) {
      case 'object': {
        if (typeof v !== 'object' || v === null || Array.isArray(v)) {
          issues.push({ path: p, message: 'expected object' });
          return;
        }
        const o = v as Record<string, unknown>;
        for (const req of s.required ?? []) if (!(req in o)) issues.push({ path: `${p}.${req}`, message: 'missing required property' });
        for (const [k, sub] of Object.entries(s.properties)) if (k in o) walk(o[k], sub, `${p}.${k}`);
        if (s.additionalProperties === false) {
          for (const k of Object.keys(o)) if (!(k in s.properties)) issues.push({ path: `${p}.${k}`, message: 'unexpected property' });
        }
        return;
      }
      case 'array': {
        if (!Array.isArray(v)) {
          issues.push({ path: p, message: 'expected array' });
          return;
        }
        if (s.minItems !== undefined && v.length < s.minItems) issues.push({ path: p, message: `expected at least ${s.minItems} items` });
        if (s.maxItems !== undefined && v.length > s.maxItems) issues.push({ path: p, message: `expected at most ${s.maxItems} items` });
        v.forEach((item, i) => walk(item, s.items, `${p}[${i}]`));
        return;
      }
      case 'string':
        if (typeof v !== 'string') issues.push({ path: p, message: 'expected string' });
        else if (s.enum && !s.enum.includes(v)) issues.push({ path: p, message: `expected one of ${s.enum.join('|')}` });
        return;
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) issues.push({ path: p, message: 'expected finite number' });
        return;
      case 'integer':
        if (typeof v !== 'number' || !Number.isInteger(v)) issues.push({ path: p, message: 'expected integer' });
        return;
      case 'boolean':
        if (typeof v !== 'boolean') issues.push({ path: p, message: 'expected boolean' });
        return;
    }
  };
  walk(value, schema, path);
  return issues;
}

/** Strip ```json fences / leading prose that small models sometimes emit, then JSON.parse. */
export function parseModelJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!;
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end < start) return { ok: false, error: 'no JSON object found in model output' };
  try {
    return { ok: true, value: JSON.parse(t.slice(start, end + 1)) };
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${(e as Error).message}` };
  }
}

// ───────────────────────────── Normalisation to the domain model ─────────────────────────────

export type CompileOutcome<N> = { ok: true; network: N } | { ok: false; violations: Violation[] };

const schemaViolations = (issues: SchemaIssue[]): Violation[] =>
  issues.slice(0, 20).map((i) => ({ code: 'SCHEMA', severity: 'error', target: i.path, message: `${i.path}: ${i.message}` }));

interface RawReaction {
  id: string;
  name: string;
  reactants: StoichTerm[];
  products: StoichTerm[];
  exchange: boolean;
  rateLaw: 'mass_action' | 'michaelis_menten' | 'constant';
  kf: number;
  kr: number;
  vmax: number;
  km: number;
  substrate: string;
  inhibitor: string;
  ki: number;
  inhibitionMode: 'none' | InhibitionMode;
  v: number;
}

function toRateLaw(r: RawReaction): RateLaw {
  switch (r.rateLaw) {
    case 'mass_action':
      return { type: 'mass_action', kf: r.kf, kr: r.kr };
    case 'constant':
      return { type: 'constant', v: r.v };
    case 'michaelis_menten': {
      const substrate = r.substrate || r.reactants[0]?.species || '';
      const law: RateLaw = { type: 'michaelis_menten', vmax: r.vmax, km: r.km, substrate };
      if (r.inhibitor && r.inhibitionMode !== 'none') {
        law.inhibitor = { species: r.inhibitor, ki: r.ki, mode: r.inhibitionMode };
      }
      return law;
    }
  }
}

// ───────────────────────────── Compact on-device contract ─────────────────────────────

/**
 * On-device models generate slowly (measured: the full contract needs ~850 output tokens for the
 * glycolysis scenario, which exceeded 120 s on a consumer laptop). This contract writes each reaction as
 * an equation string over species ids plus a handful of short parameters, about 2.5× less output.
 * The gate is unaffected: every equation is parsed and audited atom-by-atom exactly as before.
 */
export const COMPACT_REACTION_SCHEMA: JsonSchema = obj(
  {
    title: str('Short title'),
    species: arr(
      obj(
        {
          id: str('short lowercase id starting with a letter, e.g. glc, atp, h'),
          f: str('molecular formula; charge with ^, e.g. HPO4^2-'),
          z: int('net integer charge'),
          c0: num('initial concentration, mM'),
          fixed: bool('true if buffered/clamped'),
        },
        ['id', 'f', 'z', 'c0'],
      ),
      { min: 1, max: 30 },
    ),
    reactions: arr(
      obj(
        {
          id: str('e.g. R1 or enzyme abbreviation'),
          eq: str('equation over species ids, e.g. "glc + atp -> g6p + adp + h"; "<=>" if reversible'),
          law: enm(['ma', 'mm', 'const'], 'ma = mass action, mm = Michaelis-Menten, const = constant flux'),
          k: num('ma: kf; mm: Vmax (mM/min); const: flux (mM/min)'),
          k2: num('ma: kr (0 if irreversible); mm: Km (mM)'),
          s: str('mm only: substrate id'),
          inh: str('optional inhibitor id'),
          ki: num('inhibitor Ki (mM)'),
          mode: enm(['competitive', 'noncompetitive', 'uncompetitive']),
          x: bool('true ONLY for boundary uptake/secretion'),
        },
        ['id', 'eq', 'law', 'k'],
      ),
      { min: 1, max: 30 },
    ),
    tEnd: num('Simulation horizon, minutes'),
  },
  ['title', 'species', 'reactions', 'tEnd'],
  'A mass- and charge-balanced reaction network (compact form)',
);

/** True when a model answered in the compact contract (reactions carry an `eq` string). */
export function isCompactReaction(value: unknown): boolean {
  const rs = (value as { reactions?: unknown })?.reactions;
  return Array.isArray(rs) && rs.length > 0 && rs.every((r) => typeof (r as { eq?: unknown })?.eq === 'string');
}

const SPECIES_ID = /^[A-Za-z][A-Za-z0-9_]*$/;

export function normalizeCompactReaction(value: unknown, id: string): CompileOutcome<ReactionNetwork> {
  const issues = validateJson(value, COMPACT_REACTION_SCHEMA);
  if (issues.length > 0) return { ok: false, violations: schemaViolations(issues) };
  const raw = value as {
    title: string;
    species: Array<{ id: string; f: string; z: number; c0: number; fixed?: boolean }>;
    reactions: Array<{ id: string; eq: string; law: 'ma' | 'mm' | 'const'; k: number; k2?: number; s?: string; inh?: string; ki?: number; mode?: InhibitionMode; x?: boolean }>;
    tEnd: number;
  };
  const violations: Violation[] = [];
  raw.species.forEach((s, i) => {
    if (!SPECIES_ID.test(s.id)) {
      violations.push({ code: 'SCHEMA', severity: 'error', target: `$.species[${i}].id`, message: `Species id "${s.id}" must start with a letter and use only letters, digits and _ (so "2 x" is never read as an id).` });
    }
  });
  const reactions: Reaction[] = [];
  raw.reactions.forEach((r, i) => {
    let eq: ParsedEquation;
    try {
      eq = parseReactionEquation(r.eq);
    } catch (e) {
      violations.push({ code: 'SCHEMA', severity: 'error', target: `$.reactions[${i}].eq`, message: `${r.id}: cannot parse equation "${r.eq}" (${(e as Error).message}).` });
      return;
    }
    const terms = (ts: ParsedEquation['reactants']): StoichTerm[] => ts.map((t) => ({ species: t.species, coefficient: t.coefficient }));
    const reactants = terms(eq.reactants);
    let rateLaw: RateLaw;
    if (r.law === 'const') rateLaw = { type: 'constant', v: r.k };
    else if (r.law === 'ma') rateLaw = { type: 'mass_action', kf: r.k, kr: r.k2 ?? 0 };
    else {
      // Missing Km becomes NaN on purpose: the audit then reports an exact INVALID_PARAMETER for repair.
      rateLaw = { type: 'michaelis_menten', vmax: r.k, km: r.k2 ?? Number.NaN, substrate: r.s || reactants[0]?.species || '' };
      if (r.inh) rateLaw.inhibitor = { species: r.inh, ki: r.ki ?? Number.NaN, mode: r.mode ?? 'competitive' };
    }
    reactions.push({ id: r.id, reactants, products: terms(eq.products), rateLaw, ...(r.x ? { exchange: true } : {}) });
  });
  if (violations.length > 0) return { ok: false, violations };
  return {
    ok: true,
    network: {
      kind: 'reaction',
      id,
      title: raw.title,
      species: raw.species.map((s) => ({ id: s.id, formula: s.f, charge: s.z, initialConcentration: s.c0, ...(s.fixed ? { fixed: true } : {}) })),
      reactions,
      simulation: { tEnd: raw.tEnd },
    },
  };
}

/** Accepts either contract: the compact on-device form or the full form. */
export function normalizeReactionCompile(value: unknown, id: string): CompileOutcome<ReactionNetwork> {
  if (isCompactReaction(value)) return normalizeCompactReaction(value, id);
  return normalizeFullReaction(value, id);
}

function normalizeFullReaction(value: unknown, id: string): CompileOutcome<ReactionNetwork> {
  const issues = validateJson(value, REACTION_COMPILE_SCHEMA);
  if (issues.length > 0) return { ok: false, violations: schemaViolations(issues) };
  const raw = value as {
    title: string;
    species: Array<{ id: string; name: string; formula: string; charge: number; initialConcentration: number; fixed: boolean }>;
    reactions: RawReaction[];
    tEnd: number;
    assumptions: string[];
  };
  const reactions: Reaction[] = raw.reactions.map((r) => ({
    id: r.id,
    name: r.name,
    reactants: r.reactants.map((t) => ({ species: t.species, coefficient: t.coefficient })),
    products: r.products.map((t) => ({ species: t.species, coefficient: t.coefficient })),
    rateLaw: toRateLaw(r),
    ...(r.exchange ? { exchange: true } : {}),
  }));
  return {
    ok: true,
    network: {
      kind: 'reaction',
      id,
      title: raw.title,
      species: raw.species.map((s) => ({
        id: s.id,
        name: s.name,
        formula: s.formula,
        charge: s.charge,
        initialConcentration: s.initialConcentration,
        ...(s.fixed ? { fixed: true } : {}),
      })),
      reactions,
      simulation: { tEnd: raw.tEnd },
      assumptions: raw.assumptions,
    },
  };
}

export function normalizeFluxCompile(value: unknown, id: string): CompileOutcome<FluxNetwork> {
  const issues = validateJson(value, FLUX_COMPILE_SCHEMA);
  if (issues.length > 0) return { ok: false, violations: schemaViolations(issues) };
  const raw = value as {
    title: string;
    currency: string;
    unit: string;
    pools: Array<{ id: string; name: string; stock: number }>;
    fluxes: Array<{ id: string; from: string; to: string; law: 'constant' | 'linear'; rate: number; k: number }>;
    observedAccumulation: Array<{ pool: string; rate: number }>;
    tEnd: number;
    assumptions: string[];
  };
  const endpoint = (s: string): string | null => (s === EXTERNAL || s === '' ? null : s);
  const fluxes: Flux[] = raw.fluxes.map((f) => ({
    id: f.id,
    from: endpoint(f.from),
    to: endpoint(f.to),
    law: f.law === 'constant' ? { type: 'constant', rate: f.rate } : { type: 'linear', k: f.k },
  }));
  const observed: Record<string, number> = {};
  for (const o of raw.observedAccumulation) observed[o.pool] = o.rate;
  return {
    ok: true,
    network: {
      kind: 'flux',
      id,
      title: raw.title,
      currency: raw.currency,
      unit: raw.unit,
      pools: raw.pools.map((p) => ({ id: p.id, name: p.name, stock: p.stock })),
      fluxes,
      ...(raw.observedAccumulation.length > 0 ? { observedAccumulation: observed } : {}),
      simulation: { tEnd: raw.tEnd },
      assumptions: raw.assumptions,
    },
  };
}

// ───────────────────────────── Synthesis output ─────────────────────────────

export interface SynthesisResult {
  summary: string;
  mechanisticInsights: Array<{ claim: string; basis: string; confidence: 'low' | 'medium' | 'high' }>;
  protocols: Array<{ title: string; objective: string; steps: string[]; readouts: string[]; expectedOutcome: string }>;
  crossReferences: Array<{ topic: string; relevance: string }>;
  risks: string[];
}

export function normalizeSynthesis(value: unknown): { ok: true; synthesis: SynthesisResult } | { ok: false; issues: SchemaIssue[] } {
  const issues = validateJson(value, SYNTHESIS_SCHEMA);
  return issues.length === 0 ? { ok: true, synthesis: value as SynthesisResult } : { ok: false, issues };
}
