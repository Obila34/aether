/**
 * Prompt builders. On-device prompts are kept compact: Chrome's on-device model has a
 * ~9k-token budget per session, and the Firebase SDK ignores `systemInstruction` on-device,
 * so the instructions travel inside the prompt text itself.
 */

import type { NetworkDomain, ReactionOrFluxNetwork, TelemetryPayload, VerificationReport, Violation } from './types';
import { EXTERNAL } from './schema';

const REACTION_RULES = [
  'You compile biochemical hypotheses into a reaction network JSON. Output JSON only.',
  'Units: concentration mM, time min, Vmax mM/min, Km and Ki mM.',
  'Every non-exchange reaction MUST conserve every element and net charge exactly (products minus reactants = 0).',
  'Include cofactors and protons explicitly (ATP, ADP, Pi, NAD+, NADH, H+, H2O) so reactions balance.',
  'Use real molecular formulas. Write charge with ^, e.g. "HPO4^2-", and set the integer "charge" field to match.',
  'Set exchange=true only for uptake/secretion across the system boundary.',
  'Fill unused numeric parameters with 0 and unused strings with "".',
  'For michaelis_menten set substrate to one of the reactants. For inhibition set inhibitor, ki and inhibitionMode.',
].join('\n');

const FLUX_RULES = [
  'You compile field or sensor telemetry into a compartment flux-budget JSON. Output JSON only.',
  `Use "${EXTERNAL}" as from/to for flows crossing the system boundary (inputs, losses, sinks).`,
  'Rates are per minute and >= 0; reverse the direction instead of using negative rates.',
  'law "constant": fixed rate. law "linear": rate = k * stock(from).',
  'observedAccumulation lists measured dStock/dt per pool; each must equal inflows minus outflows for that pool.',
  'Fill unused numeric parameters with 0.',
].join('\n');

/** Short instructions for the compact on-device contract (fewer input tokens, fewer output tokens). */
/**
 * Worked example for small on-device models (deliberately a DIFFERENT pathway, so the model learns the
 * format rather than copying an answer). Verified balanced by a unit test.
 */
export const COMPACT_EXAMPLE = {
  title: 'Lactate dehydrogenase with oxamate inhibition',
  species: [
    { id: 'pyr', f: 'C3H3O3^-', z: -1, c0: 2 },
    // NADH must exceed pyruvate: the rate law depends only on pyruvate, so 0.5 mM NADH would be driven
    // negative at t ≈ 0.5 min (the gate's NEGATIVE_CONCENTRATION check caught this in the example itself).
    { id: 'nadh', f: 'C21H27N7O14P2^2-', z: -2, c0: 3 },
    { id: 'h', f: 'H+', z: 1, c0: 0.0001, fixed: true },
    { id: 'lac', f: 'C3H5O3^-', z: -1, c0: 0 },
    { id: 'nad', f: 'C21H26N7O14P2^-', z: -1, c0: 0.5 },
    { id: 'oxm', f: 'C2H2NO3^-', z: -1, c0: 0.3 },
  ],
  reactions: [{ id: 'LDH', eq: 'pyr + nadh + h -> lac + nad', law: 'mm', k: 1.2, k2: 0.15, s: 'pyr', inh: 'oxm', ki: 0.2 }],
  tEnd: 30,
};

const REACTION_RULES_COMPACT = [
  'Compile the hypothesis into reaction-network JSON. Output JSON only.',
  'species: ONLY real chemical substances, each with a real molecular formula f (charge with ^, e.g. HPO4^2-), integer charge z, and c0 in mM. id: lowercase, starts with a letter.',
  'NEVER create a species or a reaction for a condition or a process (hypoxia, stress, inhibition, regulation). Express them through parameters: hypoxia = smaller k on oxygen-dependent steps; inhibition = inh + ki on the inhibited reaction.',
  'reactions: eq over species ids, e.g. "glc + atp -> g6p + adp + h"; law ma|mm|const; k (ma: kf, mm: Vmax, const: flux) and k2 (ma: kr, mm: Km).',
  'Every reaction must balance every element and charge exactly. Include H2O, H+ and Pi where needed.',
  'Set x=true only for uptake/secretion across the system boundary. Omit optional fields you do not need.',
  `Example of the format (a different pathway): ${JSON.stringify(COMPACT_EXAMPLE)}`,
].join('\n');

export function compileSystemPrompt(domain: NetworkDomain, compact = false): string {
  if (domain === 'reaction') return compact ? REACTION_RULES_COMPACT : REACTION_RULES;
  return FLUX_RULES;
}

export function compilePrompt(payload: TelemetryPayload): string {
  const label = payload.kind === 'sensor_log' ? 'RAW SENSOR LOG' : 'HYPOTHESIS';
  return `${label}:\n${payload.text.trim()}\n\nReturn the network JSON.`;
}

/**
 * Concrete next action per violation type. Small models repeat their previous answer when told only
 * *what* is wrong; telling them *what to do* is what makes local self-correction converge.
 */
export const REPAIR_HINTS: Partial<Record<Violation['code'], string>> = {
  SCHEMA: 'Follow the JSON format exactly; equations must use declared species ids and an arrow (-> or <=>).',
  INVALID_FORMULA: 'Use a real molecular formula. If this is a condition or process (e.g. hypoxia), not a chemical, DELETE the species.',
  UNKNOWN_REFERENCE: 'Every id used in an equation, substrate or inhibitor must be declared in species. Delete reactions that describe conditions or processes; put inhibition on the inhibited reaction as inh + ki.',
  INVALID_PARAMETER: 'Fix the number: k > 0; mm needs k2 = Km > 0; ki > 0; tEnd > 0.',
  DUPLICATE_ID: 'Give every species and reaction a unique id.',
  ELEMENT_IMBALANCE: 'Change coefficients or add H2O / H+ / Pi so that products − reactants = 0 for this element.',
  CHARGE_IMBALANCE: 'Fix the charges z (and ^ in f) or add H+ so that total charge is equal on both sides.',
  NEGATIVE_INITIAL: 'Initial concentrations must be ≥ 0.',
  THERMODYNAMIC_CYCLE: 'Change kf/kr so that the product of kf/kr around the cycle equals 1.',
  NEGATIVE_CONCENTRATION: 'A rate law consumes more than is present: lower that k, or regenerate the consumed species.',
  POOL_IMBALANCE: 'Make each pool’s observed change equal inflows minus outflows.',
  GLOBAL_IMBALANCE: 'Make total inflow − total outflow equal the total observed change.',
};

/** Compact, machine-precise description of what failed — the core of local self-correction. */
export function describeViolations(violations: Violation[], max = 12): string {
  const errors = violations.filter((v) => v.severity === 'error');
  const lines = errors.slice(0, max).map((v) => {
    const parts = [`- [${v.code}] ${v.target}`];
    if (v.element) parts.push(`element=${v.element}`);
    if (v.residual !== undefined) parts.push(`residual=${v.residual}`);
    parts.push(`: ${v.message}`);
    const hint = REPAIR_HINTS[v.code];
    if (hint) parts.push(`FIX: ${hint}`);
    return parts.join(' ');
  });
  if (errors.length > max) lines.push(`- … and ${errors.length - max} more`);
  return lines.join('\n');
}

export function repairPrompt(previousJson: string, violations: Violation[]): string {
  return [
    'Your previous JSON was rejected by a deterministic conservation checker. Apply every FIX below.',
    'Residual = products − reactants (or observed − computed); every residual must become exactly 0. Keep valid ids stable.',
    'Do NOT return the previous JSON unchanged.',
    '',
    'VIOLATIONS:',
    describeViolations(violations),
    '',
    'PREVIOUS JSON:',
    previousJson,
    '',
    'Return the complete corrected JSON only.',
  ].join('\n');
}

// ───────────────────────────── Stage 3 (cloud) ─────────────────────────────

export type SynthesisFocus = 'pathway_cross_reference' | 'off_target_interactions' | 'literature_synthesis' | 'protocol_generation';

const FOCUS_TEXT: Record<SynthesisFocus, string> = {
  pathway_cross_reference: 'Cross-reference this verified network against known pathways and regulatory crosstalk.',
  off_target_interactions: 'Identify plausible off-target interactions of any inhibitor or perturbation present.',
  literature_synthesis: 'Synthesise what established literature predicts for this mechanism and where the model departs from it.',
  protocol_generation: 'Design testable wet-lab or field protocols that would falsify the model.',
};

export const SYNTHESIS_SYSTEM = [
  'You are a mechanistic scientific reviewer. The network you receive has ALREADY passed deterministic',
  'mass/charge/flux conservation and numerical-stability verification. Do not alter its stoichiometry or parameters;',
  'reason about it. Ground every insight in the provided steady-state numbers. Flag uncertainty honestly.',
].join(' ');

/**
 * The only data that may leave the device: the verified graph and its deterministic metrics.
 * Raw input text, model prose (`assumptions`) and failed attempts are stripped by construction.
 */
export interface VerifiedGraphPayload {
  kind: ReactionOrFluxNetwork['kind'];
  title: string;
  nodes: Array<Record<string, string | number | boolean>>;
  edges: Array<Record<string, string | number | boolean | null>>;
  verification: {
    conservedMoieties: Array<Record<string, number>>;
    rank: number;
    steadyState: Record<string, number> | null;
    timeToSteadyMin: number | null;
    stability: string | null;
    maxRealEigenvalue: number | null;
    stiffnessRatio: number | null;
  };
}

const round = (x: number): number => (Number.isFinite(x) ? Number(x.toPrecision(6)) : x);

export function buildVerifiedGraph(report: VerificationReport): VerifiedGraphPayload {
  if (!report.isValid) throw new Error('buildVerifiedGraph: refusing to serialise an unverified network');
  const net = report.network;
  const ss = report.trajectory?.steadyState ?? null;
  const verification = {
    conservedMoieties: report.audit.conservedMoieties,
    rank: report.audit.rank,
    steadyState: ss ? Object.fromEntries(Object.entries(ss.final).map(([k, v]) => [k, round(v)])) : null,
    timeToSteadyMin: ss?.timeToSteady ?? null,
    stability: ss?.stability ?? null,
    maxRealEigenvalue: ss?.maxRealEigenvalue === null || ss === null ? null : round(ss.maxRealEigenvalue),
    stiffnessRatio: ss?.stiffnessRatio === null || ss === null ? null : round(ss.stiffnessRatio),
  };
  if (net.kind === 'reaction') {
    return {
      kind: 'reaction',
      title: net.title.slice(0, 120),
      nodes: net.species.map((s) => ({ id: s.id, name: s.name ?? s.id, formula: s.formula, charge: s.charge, c0_mM: s.initialConcentration, fixed: s.fixed === true })),
      edges: net.reactions.map((r) => {
        const side = (ts: typeof r.reactants): string => ts.map((t) => `${t.coefficient} ${t.species}`).join(' + ') || '∅';
        const law = r.rateLaw;
        const params =
          law.type === 'mass_action'
            ? `kf=${law.kf}, kr=${law.kr}`
            : law.type === 'constant'
              ? `v=${law.v}`
              : `Vmax=${law.vmax}, Km=${law.km}, S=${law.substrate}${law.inhibitor ? `, I=${law.inhibitor.species} (${law.inhibitor.mode}, Ki=${law.inhibitor.ki})` : ''}`;
        return { id: r.id, name: r.name ?? r.id, equation: `${side(r.reactants)} -> ${side(r.products)}`, rateLaw: law.type, params, exchange: r.exchange === true };
      }),
      verification,
    };
  }
  return {
    kind: 'flux',
    title: net.title.slice(0, 120),
    nodes: net.pools.map((p) => ({ id: p.id, name: p.name ?? p.id, stock: p.stock, currency: net.currency, unit: net.unit ?? '' })),
    edges: net.fluxes.map((f) => ({
      id: f.id,
      from: f.from,
      to: f.to,
      law: f.law.type,
      value: f.law.type === 'constant' ? f.law.rate : f.law.k,
    })),
    verification,
  };
}

export function synthesisPrompt(graph: VerifiedGraphPayload, focus: SynthesisFocus): string {
  return `${FOCUS_TEXT[focus]}\n\nVERIFIED GRAPH (JSON):\n${JSON.stringify(graph)}`;
}
