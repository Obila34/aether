/**
 * Aether deterministic verification engine.
 *
 * Pure, synchronous, network-free. Given any AI-produced network it answers:
 *   1. Is it well-formed?                         (ids, references, parameter domains)
 *   2. Does it conserve atoms, charge and mass?   (E·S = 0 per reaction, Σνᵢ·Mᵢ = 0)
 *   3. Does it balance its declared flux budget?  (ΔC = Inflow − Outflow − Sink per pool)
 *   4. Is it thermodynamically consistent?        (Wegscheider: Π Keq^c = 1 around every cycle)
 *   5. Does it integrate to a physical trajectory? (RK4: finite, non-negative, moiety-preserving, stable)
 * Every failure carries an exact residual so the self-correction loop knows *why*.
 */

import { ATOMIC_WEIGHTS, hillOrder } from './elements';
import { FormulaError, molarMass, parseFormula, parseReactionEquation } from './formula';
import { eigenvalues, leftNullSpace, matMul, nullSpace, rank, type Matrix } from './linalg';
import { integrateRk4 } from './ode';
import { buildSystem, jacobian, type DynamicalSystem } from './system';
import {
  DEFAULT_EPSILON,
  DEFAULT_RUNTIME_CONFIG,
  type ConservationAudit,
  type FluxNetwork,
  type ReactionNetwork,
  type ReactionOrFluxNetwork,
  type RuntimeConfig,
  type SimulationTrajectory,
  type SteadyStateMetrics,
  type Violation,
  type VerificationReport,
} from './types';

export interface AuditOptions {
  epsilon?: number;
  /** Promote warnings to errors. */
  strict?: boolean;
}

const MAX_HORIZON = 1e6;
const MAX_OUTPUT_POINTS = 20_000;

const isNonNegFinite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isPosFinite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;

function finishAudit(audit: Omit<ConservationAudit, 'isValid'>, strict: boolean): ConservationAudit {
  const violations = strict ? audit.violations.map((v) => ({ ...v, severity: 'error' as const })) : audit.violations;
  return { ...audit, violations: sortViolations(violations), isValid: !violations.some((v) => v.severity === 'error') };
}

export function sortViolations(vs: Violation[]): Violation[] {
  const rank = (v: Violation): number => (v.severity === 'error' ? 0 : 1);
  return [...vs].sort((a, b) => rank(a) - rank(b));
}

function duplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

function checkSimulationSpec(spec: { tEnd: number; outputInterval?: number } | undefined, out: Violation[]): void {
  if (!spec || !isPosFinite(spec.tEnd) || spec.tEnd > MAX_HORIZON) {
    out.push({ code: 'INVALID_PARAMETER', severity: 'error', target: 'simulation.tEnd', message: `tEnd must be in (0, ${MAX_HORIZON}].` });
    return;
  }
  if (spec.outputInterval !== undefined) {
    if (!isPosFinite(spec.outputInterval) || spec.outputInterval > spec.tEnd) {
      out.push({ code: 'INVALID_PARAMETER', severity: 'error', target: 'simulation.outputInterval', message: 'outputInterval must be in (0, tEnd].' });
    } else if (spec.tEnd / spec.outputInterval > MAX_OUTPUT_POINTS) {
      out.push({ code: 'INVALID_PARAMETER', severity: 'error', target: 'simulation.outputInterval', message: `At most ${MAX_OUTPUT_POINTS} output points.` });
    }
  }
}

function moietyMaps(S: Matrix, variables: string[], includeRow: (i: number) => boolean): Array<Record<string, number>> {
  const rows = variables.map((_, i) => i).filter(includeRow);
  if (rows.length === 0) return [];
  const sub = rows.map((i) => S[i]!);
  return leftNullSpace(sub).map((vec) => {
    const m: Record<string, number> = {};
    vec.forEach((w, k) => {
      if (w !== 0) m[variables[rows[k]!]!] = w;
    });
    return m;
  });
}

// ───────────────────────────── Reaction networks ─────────────────────────────

export function auditReactionNetwork(net: ReactionNetwork, opts: AuditOptions = {}): ConservationAudit {
  const epsilon = opts.epsilon ?? DEFAULT_EPSILON;
  const strict = opts.strict ?? false;
  const v: Violation[] = [];

  const speciesIds = net.species.map((s) => s.id);
  const reactionIds = net.reactions.map((r) => r.id);
  for (const d of duplicates(speciesIds)) v.push({ code: 'DUPLICATE_ID', severity: 'error', target: d, message: `Species id "${d}" is declared more than once.` });
  for (const d of duplicates(reactionIds)) v.push({ code: 'DUPLICATE_ID', severity: 'error', target: d, message: `Reaction id "${d}" is declared more than once.` });
  const known = new Set(speciesIds);

  // Species: formulas, charges, initial conditions.
  const composition = new Map<string, Record<string, number>>();
  for (const s of net.species) {
    if (!isNonNegFinite(s.initialConcentration)) {
      v.push({
        code: 'NEGATIVE_INITIAL',
        severity: 'error',
        target: s.id,
        message: `Initial concentration of ${s.id} must be finite and ≥ 0 (got ${s.initialConcentration}).`,
        residual: s.initialConcentration,
      });
    }
    if (!Number.isInteger(s.charge)) {
      v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: s.id, message: `Charge of ${s.id} must be an integer (got ${s.charge}).` });
    }
    try {
      const parsed = parseFormula(s.formula);
      if (parsed.charge !== null && parsed.charge !== s.charge) {
        v.push({
          code: 'CHARGE_IMBALANCE',
          severity: 'error',
          target: s.id,
          element: 'charge',
          message: `Formula "${s.formula}" encodes charge ${parsed.charge} but species declares ${s.charge}.`,
          residual: s.charge - parsed.charge,
        });
      }
      composition.set(s.id, { ...parsed.elements, charge: s.charge });
    } catch (e) {
      v.push({ code: 'INVALID_FORMULA', severity: 'error', target: s.id, message: e instanceof FormulaError ? e.message : String(e) });
    }
  }

  // Reactions: references and parameter domains.
  let referencesOk = duplicates(speciesIds).length === 0;
  for (const r of net.reactions) {
    if (r.reactants.length + r.products.length === 0) {
      v.push({ code: 'EMPTY_REACTION', severity: 'error', target: r.id, message: `Reaction ${r.id} has no reactants and no products.` });
    }
    const terms = [...r.reactants, ...r.products];
    for (const t of terms) {
      if (!known.has(t.species)) {
        referencesOk = false;
        v.push({ code: 'UNKNOWN_REFERENCE', severity: 'error', target: r.id, message: `Reaction ${r.id} references undeclared species "${t.species}".` });
      }
      if (!isPosFinite(t.coefficient)) {
        v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: r.id, message: `Coefficient of ${t.species} in ${r.id} must be finite and > 0 (got ${t.coefficient}).` });
      }
    }
    const dupTerms = duplicates([...r.reactants.map((t) => `R:${t.species}`), ...r.products.map((t) => `P:${t.species}`)]);
    for (const d of dupTerms) {
      v.push({ code: 'DUPLICATE_ID', severity: 'error', target: r.id, message: `Species ${d.slice(2)} appears twice on the same side of ${r.id}; merge coefficients.` });
    }
    const law = r.rateLaw;
    switch (law.type) {
      case 'mass_action':
        if (!isNonNegFinite(law.kf) || !isNonNegFinite(law.kr)) {
          v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: r.id, message: `Mass-action constants of ${r.id} must be finite and ≥ 0 (kf=${law.kf}, kr=${law.kr}).` });
        } else if (law.kf === 0 && law.kr === 0) {
          v.push({ code: 'INVALID_PARAMETER', severity: 'warning', target: r.id, message: `Reaction ${r.id} has kf = kr = 0 and never fires.` });
        }
        break;
      case 'michaelis_menten':
        if (!isNonNegFinite(law.vmax) || !isPosFinite(law.km)) {
          v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: r.id, message: `Michaelis–Menten parameters of ${r.id} need Vmax ≥ 0 and Km > 0 (Vmax=${law.vmax}, Km=${law.km}).` });
        }
        if (!known.has(law.substrate)) {
          referencesOk = false;
          v.push({ code: 'UNKNOWN_REFERENCE', severity: 'error', target: r.id, message: `Substrate "${law.substrate}" of ${r.id} is not a declared species.` });
        } else if (!r.reactants.some((t) => t.species === law.substrate)) {
          v.push({ code: 'INVALID_PARAMETER', severity: 'warning', target: r.id, message: `Substrate ${law.substrate} of ${r.id} is not one of its reactants.` });
        }
        if (law.inhibitor) {
          if (!known.has(law.inhibitor.species)) {
            referencesOk = false;
            v.push({ code: 'UNKNOWN_REFERENCE', severity: 'error', target: r.id, message: `Inhibitor "${law.inhibitor.species}" of ${r.id} is not a declared species.` });
          }
          if (!isPosFinite(law.inhibitor.ki)) {
            v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: r.id, message: `Ki of ${r.id} must be finite and > 0 (got ${law.inhibitor.ki}).` });
          }
        }
        break;
      case 'constant':
        if (!isNonNegFinite(law.v)) {
          v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: r.id, message: `Constant flux of ${r.id} must be finite and ≥ 0 (got ${law.v}).` });
        }
        break;
    }
  }
  checkSimulationSpec(net.simulation, v);

  const elements = [...hillOrder(new Set([...composition.values()].flatMap((c) => Object.keys(c)).filter((k) => k !== 'charge'))), 'charge'];
  const base: Omit<ConservationAudit, 'isValid'> = {
    kind: 'reaction',
    epsilon,
    strict,
    violations: v,
    elements,
    speciesOrder: speciesIds,
    reactionOrder: reactionIds,
    stoichiometricMatrix: [],
    rank: 0,
    elementResiduals: {},
    massResiduals: {},
    conservedMoieties: [],
  };
  if (!referencesOk) return finishAudit(base, strict);

  // Stoichiometric matrix S (species × reactions).
  const idx = new Map(speciesIds.map((id, i) => [id, i]));
  const S: Matrix = speciesIds.map(() => new Array<number>(reactionIds.length).fill(0));
  net.reactions.forEach((r, j) => {
    for (const t of r.reactants) S[idx.get(t.species)!]![j]! -= t.coefficient;
    for (const t of r.products) S[idx.get(t.species)!]![j]! += t.coefficient;
  });

  // Composition matrix E (elements+charge × species); residual R = E·S.
  const E: Matrix = elements.map((el) => speciesIds.map((id) => composition.get(id)?.[el] ?? 0));
  const R = matMul(E, S);
  const masses = speciesIds.map((id) => {
    const c = composition.get(id);
    if (!c) return null;
    const { charge: _charge, ...atoms } = c;
    return molarMass(atoms, ATOMIC_WEIGHTS);
  });

  const elementResiduals: Record<string, Record<string, number>> = {};
  const massResiduals: Record<string, number | null> = {};
  net.reactions.forEach((r, j) => {
    if (r.exchange) return;
    const involved = [...r.reactants, ...r.products].map((t) => t.species);
    const parsable = involved.every((id) => composition.has(id));
    if (!parsable) return; // INVALID_FORMULA already reported.
    const res: Record<string, number> = {};
    elements.forEach((el, e) => {
      const rv = R[e]![j]!;
      const clean = Math.abs(rv) <= epsilon ? 0 : rv;
      res[el] = clean;
      if (clean !== 0) {
        v.push({
          code: el === 'charge' ? 'CHARGE_IMBALANCE' : 'ELEMENT_IMBALANCE',
          severity: 'error',
          target: r.id,
          element: el,
          residual: clean,
          message:
            el === 'charge'
              ? `Reaction ${r.id} does not conserve charge: products − reactants = ${fmt(clean)}.`
              : `Reaction ${r.id} does not conserve ${el}: products − reactants = ${fmt(clean)} atom(s).`,
        });
      }
    });
    elementResiduals[r.id] = res;
    let m = 0;
    let known = true;
    speciesIds.forEach((_, i) => {
      const nu = S[i]![j]!;
      if (nu === 0) return;
      const mi = masses[i];
      if (mi === null || mi === undefined) known = false;
      else m += nu * mi;
    });
    massResiduals[r.id] = known ? (Math.abs(m) <= 1e-6 ? 0 : m) : null;
  });

  // Thermodynamic consistency: Wegscheider condition on reversible mass-action cycles.
  const revCols = net.reactions
    .map((r, j) => ({ r, j }))
    .filter(({ r }) => !r.exchange && r.rateLaw.type === 'mass_action' && r.rateLaw.kf > 0 && r.rateLaw.kr > 0);
  if (revCols.length > 1) {
    const Srev = S.map((row) => revCols.map(({ j }) => row[j]!));
    for (const cycle of nullSpace(Srev)) {
      let lnProd = 0;
      let scale = 0;
      cycle.forEach((c, k) => {
        if (c === 0) return;
        const law = revCols[k]!.r.rateLaw as { kf: number; kr: number };
        const term = c * Math.log(law.kf / law.kr);
        lnProd += term;
        scale += Math.abs(term);
      });
      if (Math.abs(lnProd) > 1e-6 * Math.max(1, scale)) {
        const members = cycle.map((c, k) => (c === 0 ? null : `${c > 0 ? '+' : ''}${fmt(c)}·${revCols[k]!.r.id}`)).filter(Boolean);
        v.push({
          code: 'THERMODYNAMIC_CYCLE',
          severity: 'error',
          target: members.join(' '),
          residual: lnProd,
          message: `Cycle [${members.join(' ')}] violates detailed balance: Σ c·ln(kf/kr) = ${fmt(lnProd)} ≠ 0 (a perpetual-motion loop).`,
        });
      }
    }
  }

  const fixedIdx = new Set(net.species.map((s, i) => (s.fixed ? i : -1)));
  return finishAudit(
    {
      ...base,
      violations: v,
      stoichiometricMatrix: S,
      rank: rank(S),
      elementResiduals,
      massResiduals,
      conservedMoieties: moietyMaps(S, speciesIds, (i) => !fixedIdx.has(i)),
    },
    strict,
  );
}

// ───────────────────────────── Flux networks ─────────────────────────────

export function auditFluxNetwork(net: FluxNetwork, opts: AuditOptions = {}): ConservationAudit {
  const epsilon = opts.epsilon ?? DEFAULT_EPSILON;
  const strict = opts.strict ?? false;
  const v: Violation[] = [];
  const poolIds = net.pools.map((p) => p.id);
  const fluxIds = net.fluxes.map((f) => f.id);
  for (const d of duplicates(poolIds)) v.push({ code: 'DUPLICATE_ID', severity: 'error', target: d, message: `Pool id "${d}" is declared more than once.` });
  for (const d of duplicates(fluxIds)) v.push({ code: 'DUPLICATE_ID', severity: 'error', target: d, message: `Flux id "${d}" is declared more than once.` });
  const known = new Set(poolIds);
  let referencesOk = duplicates(poolIds).length === 0;

  for (const p of net.pools) {
    if (!isNonNegFinite(p.stock)) {
      v.push({ code: 'NEGATIVE_INITIAL', severity: 'error', target: p.id, residual: p.stock, message: `Stock of ${p.id} must be finite and ≥ 0 (got ${p.stock}).` });
    }
  }
  for (const f of net.fluxes) {
    for (const end of [f.from, f.to]) {
      if (end !== null && !known.has(end)) {
        referencesOk = false;
        v.push({ code: 'UNKNOWN_REFERENCE', severity: 'error', target: f.id, message: `Flux ${f.id} references undeclared pool "${end}".` });
      }
    }
    if (f.from === f.to) {
      v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: f.id, message: `Flux ${f.id} has identical source and destination (${f.from ?? 'external'}).` });
    }
    if (f.law.type === 'constant' && !isNonNegFinite(f.law.rate)) {
      v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: f.id, message: `Rate of ${f.id} must be finite and ≥ 0; reverse the direction instead of using a negative rate (got ${f.law.rate}).` });
    }
    if (f.law.type === 'linear') {
      if (!isNonNegFinite(f.law.k)) v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: f.id, message: `Rate constant of ${f.id} must be finite and ≥ 0 (got ${f.law.k}).` });
      if (f.from === null) v.push({ code: 'INVALID_PARAMETER', severity: 'error', target: f.id, message: `Donor-controlled flux ${f.id} needs a source pool, not the external boundary.` });
    }
  }
  for (const key of Object.keys(net.observedAccumulation ?? {})) {
    if (!known.has(key)) {
      referencesOk = false;
      v.push({ code: 'UNKNOWN_REFERENCE', severity: 'error', target: key, message: `observedAccumulation references undeclared pool "${key}".` });
    }
  }
  checkSimulationSpec(net.simulation, v);

  const base: Omit<ConservationAudit, 'isValid'> = {
    kind: 'flux',
    epsilon,
    strict,
    violations: v,
    elements: [net.currency],
    speciesOrder: poolIds,
    reactionOrder: fluxIds,
    stoichiometricMatrix: [],
    rank: 0,
    elementResiduals: {},
    massResiduals: {},
    conservedMoieties: [],
  };
  if (!referencesOk) return finishAudit(base, strict);

  const sys = buildSystem(net);
  const rates = new Float64Array(fluxIds.length);
  sys.rates(sys.x0, rates);
  const dx = new Float64Array(sys.variables.length);
  sys.rhs(0, sys.x0, dx);

  const poolResiduals: Record<string, number> = {};
  const observed = net.observedAccumulation ?? {};
  net.pools.forEach((p, i) => {
    const obs = observed[p.id];
    if (obs === undefined) return;
    let scale = 0;
    net.fluxes.forEach((f, j) => {
      if (f.from === p.id || f.to === p.id) scale += Math.abs(rates[j]!);
    });
    const computed = dx[i]!;
    const residual = obs - computed;
    const clean = Math.abs(residual) <= epsilon * Math.max(1, scale, Math.abs(obs)) ? 0 : residual;
    poolResiduals[p.id] = clean;
    if (clean !== 0) {
      v.push({
        code: 'POOL_IMBALANCE',
        severity: 'error',
        target: p.id,
        element: net.currency,
        residual: clean,
        message: `Pool ${p.id}: observed accumulation ${fmt(obs)} ≠ inflow − outflow = ${fmt(computed)} (Δ = ${fmt(clean)} ${net.unit ?? ''}).`.trim(),
      });
    }
  });

  let globalResidual: number | undefined;
  if (net.pools.length > 0 && net.pools.every((p) => observed[p.id] !== undefined)) {
    let extIn = 0;
    let extOut = 0;
    net.fluxes.forEach((f, j) => {
      if (f.from === null) extIn += rates[j]!;
      if (f.to === null) extOut += rates[j]!;
    });
    const accum = net.pools.reduce((s, p) => s + observed[p.id]!, 0);
    const g = extIn - extOut - accum;
    globalResidual = Math.abs(g) <= epsilon * Math.max(1, extIn, extOut) ? 0 : g;
    if (globalResidual !== 0) {
      v.push({
        code: 'GLOBAL_IMBALANCE',
        severity: 'error',
        target: 'network',
        element: net.currency,
        residual: globalResidual,
        message: `System budget does not close: inflow ${fmt(extIn)} − outflow ${fmt(extOut)} − accumulation ${fmt(accum)} = ${fmt(globalResidual)}.`,
      });
    }
  }

  return finishAudit(
    {
      ...base,
      violations: v,
      speciesOrder: sys.variables,
      stoichiometricMatrix: sys.S,
      rank: rank(sys.S),
      conservedMoieties: moietyMaps(sys.S, sys.variables, () => true),
      poolResiduals,
      ...(globalResidual !== undefined ? { globalResidual } : {}),
    },
    strict,
  );
}

export function auditNetwork(net: ReactionOrFluxNetwork, opts: AuditOptions = {}): ConservationAudit {
  return net.kind === 'reaction' ? auditReactionNetwork(net, opts) : auditFluxNetwork(net, opts);
}

/**
 * Quick check of a single written equation, treating each token as a formula.
 * e.g. auditEquation('C6H12O6 + 6 O2 -> 6 CO2 + 6 H2O').isValid === true
 */
export function auditEquation(equation: string, opts: AuditOptions = {}): ConservationAudit {
  const eq = parseReactionEquation(equation);
  const tokens = [...new Set([...eq.reactants, ...eq.products].map((t) => t.species))];
  const net: ReactionNetwork = {
    kind: 'reaction',
    id: 'equation',
    title: equation,
    species: tokens.map((tok) => {
      let charge = 0;
      try {
        charge = parseFormula(tok).charge ?? 0;
      } catch {
        /* reported by the audit as INVALID_FORMULA */
      }
      return { id: tok, formula: tok, charge, initialConcentration: 0 };
    }),
    reactions: [
      {
        id: 'R1',
        reactants: eq.reactants.map((t) => ({ species: t.species, coefficient: t.coefficient })),
        products: eq.products.map((t) => ({ species: t.species, coefficient: t.coefficient })),
        rateLaw: { type: 'mass_action', kf: 1, kr: eq.reversible ? 1 : 0 },
      },
    ],
    simulation: { tEnd: 1 },
  };
  return auditReactionNetwork(net, opts);
}

// ───────────────────────────── Dynamics ─────────────────────────────

export interface SimulateOptions {
  odeStepSize?: number;
  maxSteps?: number;
  strict?: boolean;
  /** Moieties to track for drift; defaults to the left null space of S over dynamic variables. */
  moieties?: Array<Record<string, number>>;
}

const STEADY_TOL = 1e-6;

export function simulate(net: ReactionOrFluxNetwork, opts: SimulateOptions = {}): SimulationTrajectory {
  const sys = buildSystem(net);
  const tEnd = net.simulation.tEnd;
  const outputInterval = net.simulation.outputInterval ?? tEnd / 200;
  const res = integrateRk4(sys.rhs, sys.x0, {
    tEnd,
    hMax: Math.min(opts.odeStepSize ?? DEFAULT_RUNTIME_CONFIG.odeStepSize, outputInterval),
    outputInterval,
    maxSteps: opts.maxSteps ?? DEFAULT_RUNTIME_CONFIG.maxSimulationSteps,
    nonNegative: sys.nonNegative,
    variables: sys.variables,
  });

  const anomalies: Violation[] = res.failure ? [res.failure] : [];
  const moieties = opts.moieties ?? moietyMaps(sys.S, sys.variables, (i) => !sys.fixed[i]);
  const steadyState = res.status === 'ok' ? steadyStateMetrics(sys, res.t, res.y, moieties) : null;

  if (steadyState) {
    if (steadyState.moietyDrift > 1e-6) {
      anomalies.push({
        code: 'MOIETY_DRIFT',
        severity: 'warning',
        target: 'integrator',
        residual: steadyState.moietyDrift,
        message: `Conserved totals drifted by a relative ${steadyState.moietyDrift.toExponential(2)} over the trajectory.`,
      });
    }
    if (steadyState.stability === 'unstable') {
      anomalies.push({
        code: 'UNSTABLE_EIGENVALUE',
        severity: 'warning',
        target: 'jacobian',
        residual: steadyState.maxRealEigenvalue ?? undefined,
        message: `Jacobian at t_end has an eigenvalue with Re λ = ${fmt(steadyState.maxRealEigenvalue ?? NaN)} > 0 (locally unstable).`,
      });
    }
  }
  const final = opts.strict ? anomalies.map((a) => ({ ...a, severity: 'error' as const })) : anomalies;

  return {
    variables: sys.variables,
    t: res.t,
    y: res.y,
    status: res.status,
    acceptedSteps: res.acceptedSteps,
    rejectedSteps: res.rejectedSteps,
    minStep: res.minStep,
    maxStep: res.maxStep,
    anomalies: sortViolations(final),
    steadyState,
  };
}

function normalizedRate(sys: DynamicalSystem, x: Float64Array, scratch: Float64Array): number {
  sys.rhs(0, x, scratch);
  let maxX = 0;
  let maxRate = 0;
  for (let i = 0; i < x.length; i++) {
    if (!sys.nonNegative[i]) continue; // the external reservoir legitimately keeps moving
    maxX = Math.max(maxX, Math.abs(x[i]!));
    maxRate = Math.max(maxRate, Math.abs(scratch[i]!));
  }
  return maxRate / (maxX + 1e-12);
}

function steadyStateMetrics(sys: DynamicalSystem, t: number[], y: number[][], moieties: Array<Record<string, number>>): SteadyStateMetrics {
  const n = sys.variables.length;
  const scratch = new Float64Array(n);
  const last = Float64Array.from(y[y.length - 1]!);
  const maxRelativeRate = normalizedRate(sys, last, scratch);

  let timeToSteady: number | null = null;
  for (let k = y.length - 1; k >= 0; k--) {
    if (normalizedRate(sys, Float64Array.from(y[k]!), scratch) < STEADY_TOL) timeToSteady = t[k]!;
    else break;
  }

  // Integrity: every conserved moiety lᵀx must stay constant along the numerical trajectory.
  const idx = new Map(sys.variables.map((v, i) => [v, i]));
  let moietyDrift = 0;
  for (const m of moieties) {
    const entries = Object.entries(m).map(([id, w]) => [idx.get(id)!, w] as const);
    const total = (row: number[]): number => entries.reduce((s, [i, w]) => s + w * row[i]!, 0);
    const t0 = total(y[0]!);
    for (const row of y) moietyDrift = Math.max(moietyDrift, Math.abs(total(row) - t0) / (Math.abs(t0) + 1e-12));
  }

  // Local stability from the Jacobian spectrum. Each conserved moiety contributes an exact zero eigenvalue.
  const J = jacobian(sys, last);
  const eig = eigenvalues(J);
  let maxRealEigenvalue: number | null = null;
  let stability: SteadyStateMetrics['stability'] = 'unknown';
  let stiffnessRatio: number | null = null;
  if (eig) {
    const mag = eig.reduce((s, e) => Math.max(s, Math.hypot(e.re, e.im)), 0);
    const tol = 1e-6 * Math.max(1, mag);
    maxRealEigenvalue = eig.reduce((s, e) => Math.max(s, e.re), -Infinity);
    if (eig.length === 0) maxRealEigenvalue = 0;
    const expectedZeros = n - rank(sys.effectiveS);
    const nearZero = eig.filter((e) => Math.abs(e.re) <= tol).length;
    stability = maxRealEigenvalue > tol ? 'unstable' : nearZero > expectedZeros ? 'marginal' : 'stable';
    const nonzero = eig.map((e) => Math.abs(e.re)).filter((r) => r > tol);
    stiffnessRatio = nonzero.length > 0 ? Math.max(...nonzero) / Math.min(...nonzero) : null;
  }

  return {
    final: Object.fromEntries(sys.variables.map((v, i) => [v, last[i]!])),
    maxRelativeRate,
    isSteady: maxRelativeRate < STEADY_TOL,
    timeToSteady,
    eigenvalues: eig,
    maxRealEigenvalue,
    stability,
    stiffnessRatio,
    moietyDrift,
  };
}

// ───────────────────────────── Gate entry point ─────────────────────────────

/**
 * The deterministic gate. Static audit first; integrate only physically admissible
 * systems. `isValid` is the single bit that controls cloud escalation.
 */
export function verifyNetwork(net: ReactionOrFluxNetwork, config: Partial<RuntimeConfig> = {}): VerificationReport {
  const cfg = { ...DEFAULT_RUNTIME_CONFIG, ...config };
  const audit = auditNetwork(net, { epsilon: cfg.conservationEpsilon, strict: cfg.strictConservationMode });
  let trajectory: SimulationTrajectory | null = null;
  if (audit.isValid) {
    trajectory = simulate(net, {
      odeStepSize: cfg.odeStepSize,
      maxSteps: cfg.maxSimulationSteps,
      strict: cfg.strictConservationMode,
      moieties: net.kind === 'flux' ? audit.conservedMoieties : undefined,
    });
  }
  const violations = sortViolations([...audit.violations, ...(trajectory?.anomalies ?? [])]);
  const isValid =
    audit.isValid && trajectory !== null && trajectory.status === 'ok' && !trajectory.anomalies.some((a) => a.severity === 'error');
  return { network: net, audit, trajectory, isValid, violations };
}

function fmt(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (Number.isInteger(x)) return String(x);
  const a = Math.abs(x);
  return a !== 0 && (a < 1e-3 || a >= 1e6) ? x.toExponential(3) : String(Number(x.toPrecision(6)));
}
