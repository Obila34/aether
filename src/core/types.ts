/**
 * Aether — core domain model.
 *
 * Everything in `src/core` is pure TypeScript: no DOM, no Firebase, no network.
 * Units convention (enforced by prompts, not by the type system):
 *   concentration = mM, time = min, rate = mM/min, stock = currency unit, flux = unit/min.
 */

/** Default absolute tolerance for conservation residuals (atoms, charge). */
export const DEFAULT_EPSILON = 1e-9;

// ───────────────────────────── Stage-1 input ─────────────────────────────

export type NetworkDomain = 'reaction' | 'flux';

/** Raw, unverified input handed to the local compiler (Stage 1). */
export interface TelemetryPayload {
  id?: string;
  /** Free-text research hypothesis, or a raw sensor/telemetry log dump. */
  kind: 'hypothesis' | 'sensor_log';
  /** Which network family the compiler must emit. */
  domain: NetworkDomain;
  text: string;
  source?: string;
  capturedAt?: string;
}

// ───────────────────────────── Reaction networks ─────────────────────────────

export type SpeciesId = string;

export interface Species {
  id: SpeciesId;
  name?: string;
  /** Condensed molecular formula, e.g. "C6H12O6", "Ca(OH)2", "HPO4^2-". */
  formula: string;
  /** Net integer charge. If the formula carries a charge suffix, both must agree. */
  charge: number;
  /** Initial concentration (mM). */
  initialConcentration: number;
  /** Boundary species clamped at its initial value (buffered pool, e.g. ATP in a fixed-energy-charge model). */
  fixed?: boolean;
}

export interface StoichTerm {
  species: SpeciesId;
  /** Strictly positive stoichiometric coefficient. */
  coefficient: number;
}

export type InhibitionMode = 'competitive' | 'noncompetitive' | 'uncompetitive';

export interface Inhibitor {
  species: SpeciesId;
  /** Inhibition constant (mM). */
  ki: number;
  mode: InhibitionMode;
}

export type RateLaw =
  /** v = kf·Π[R]^ν − kr·Π[P]^ν. kr = 0 ⇒ irreversible. */
  | { type: 'mass_action'; kf: number; kr: number }
  /** v = Vmax·[S] / (Km + [S]), with optional reversible-free inhibition. */
  | { type: 'michaelis_menten'; vmax: number; km: number; substrate: SpeciesId; inhibitor?: Inhibitor }
  /** Zero-order flux (mM/min). */
  | { type: 'constant'; v: number };

export interface Reaction {
  id: string;
  name?: string;
  reactants: StoichTerm[];
  products: StoichTerm[];
  rateLaw: RateLaw;
  /**
   * Declared boundary exchange (uptake/secretion/sink). Exchange reactions are the
   * ONLY reactions exempt from atomic balance, and must be explicitly flagged.
   */
  exchange?: boolean;
}

export interface SimulationSpec {
  /** Simulated horizon (min). */
  tEnd: number;
  /** Output sampling interval (min). Defaults to tEnd / 200. */
  outputInterval?: number;
}

export interface ReactionNetwork {
  kind: 'reaction';
  id: string;
  title: string;
  species: Species[];
  reactions: Reaction[];
  simulation: SimulationSpec;
  assumptions?: string[];
}

// ───────────────────────────── Flux (compartment) networks ─────────────────────────────

/** `null` endpoint = outside the system boundary (external source / sink). */
export type PoolRef = string | null;

export type FluxLaw =
  | { type: 'constant'; rate: number }
  /** Donor-controlled: rate = k · stock(from). Requires a non-null `from`. */
  | { type: 'linear'; k: number };

export interface Pool {
  id: string;
  name?: string;
  stock: number;
}

export interface Flux {
  id: string;
  from: PoolRef;
  to: PoolRef;
  law: FluxLaw;
}

export interface FluxNetwork {
  kind: 'flux';
  id: string;
  title: string;
  /** Conserved currency being tracked, e.g. "C", "N", "H2O". */
  currency: string;
  unit?: string;
  pools: Pool[];
  fluxes: Flux[];
  /** Measured dStock/dt per pool (e.g. from field sensors). Must equal Σin − Σout. */
  observedAccumulation?: Record<string, number>;
  simulation: SimulationSpec;
  assumptions?: string[];
}

export type ReactionOrFluxNetwork = ReactionNetwork | FluxNetwork;

// ───────────────────────────── Verification output ─────────────────────────────

export type ViolationCode =
  | 'SCHEMA'
  | 'DUPLICATE_ID'
  | 'UNKNOWN_REFERENCE'
  | 'INVALID_FORMULA'
  | 'INVALID_PARAMETER'
  | 'NEGATIVE_INITIAL'
  | 'EMPTY_REACTION'
  | 'ELEMENT_IMBALANCE'
  | 'CHARGE_IMBALANCE'
  | 'POOL_IMBALANCE'
  | 'GLOBAL_IMBALANCE'
  | 'THERMODYNAMIC_CYCLE'
  | 'NEGATIVE_CONCENTRATION'
  | 'NON_FINITE_STATE'
  | 'STIFF_DIVERGENCE'
  | 'UNSTABLE_EIGENVALUE'
  | 'MOIETY_DRIFT';

export type Severity = 'error' | 'warning';

export interface Violation {
  code: ViolationCode;
  severity: Severity;
  /** Offending entity: reaction id, species id, pool id, JSON path, or "network". */
  target: string;
  message: string;
  /** Element symbol (or "charge") for balance violations. */
  element?: string;
  /** Signed residual: products − reactants (reactions) or observed − computed (pools). */
  residual?: number;
}

export interface ConservationAudit {
  kind: NetworkDomain;
  /** True iff no `error`-severity violation exists (after strict-mode promotion). */
  isValid: boolean;
  epsilon: number;
  strict: boolean;
  violations: Violation[];
  /** Row labels of the composition matrix (elements …, "charge"). */
  elements: string[];
  speciesOrder: string[];
  reactionOrder: string[];
  /** Stoichiometric matrix S (species × reactions). For flux networks: pools (+ external reservoir) × fluxes. */
  stoichiometricMatrix: number[][];
  rank: number;
  /** reactionId → element → residual (products − reactants). Only non-exchange reactions. */
  elementResiduals: Record<string, Record<string, number>>;
  /** reactionId → Σ νᵢ·Mᵢ (Da); null when an element has no tabulated standard atomic weight. */
  massResiduals: Record<string, number | null>;
  /** Basis of the left null space of S (conserved moieties), as sparse speciesId → weight maps. */
  conservedMoieties: Array<Record<string, number>>;
  /** Flux networks: poolId → observed − (Σin − Σout). */
  poolResiduals?: Record<string, number>;
  /** Flux networks: Σ external inflow − Σ external outflow − Σ accumulation. */
  globalResidual?: number;
}

export interface Eigenvalue {
  re: number;
  im: number;
}

export interface SteadyStateMetrics {
  final: Record<string, number>;
  /** max |dxᵢ/dt| / (max |x| + 1e-12) at t_end (1/min). */
  maxRelativeRate: number;
  isSteady: boolean;
  /** First output time after which the system stays steady; null if never. */
  timeToSteady: number | null;
  eigenvalues: Eigenvalue[] | null;
  maxRealEigenvalue: number | null;
  stability: 'stable' | 'marginal' | 'unstable' | 'unknown';
  /** max |Re λ| / min nonzero |Re λ|. Large values ⇒ stiff system. */
  stiffnessRatio: number | null;
  /** max over moieties and time of |lᵀx(t) − lᵀx(0)| / (|lᵀx(0)| + 1e-12). Integrator integrity check. */
  moietyDrift: number;
}

export interface SimulationTrajectory {
  variables: string[];
  t: number[];
  /** y[k][i] = value of variables[i] at t[k]. */
  y: number[][];
  status: 'ok' | 'failed';
  acceptedSteps: number;
  rejectedSteps: number;
  minStep: number;
  maxStep: number;
  anomalies: Violation[];
  steadyState: SteadyStateMetrics | null;
}

export interface VerificationReport {
  network: ReactionOrFluxNetwork;
  audit: ConservationAudit;
  /** Present only when the static audit passed (no point integrating an unphysical system). */
  trajectory: SimulationTrajectory | null;
  /** Gate decision: static audit valid AND trajectory free of error-severity anomalies. */
  isValid: boolean;
  /** All violations (static + dynamic), sorted errors first. */
  violations: Violation[];
}

// ───────────────────────────── Runtime configuration ─────────────────────────────

/** Live-tunable thresholds. Sourced from Firebase Remote Config, with these semantics. */
export interface RuntimeConfig {
  /** Max local (on-device) self-correction attempts after the first compile. */
  maxLocalRetries: number;
  /** Max RK4 step (min). The integrator adapts below this. */
  odeStepSize: number;
  /** Promote warnings (unstable eigenvalues, moiety drift, …) to gate-blocking errors. */
  strictConservationMode: boolean;
  /** Allow PREFER_ON_DEVICE (may run in cloud) when Chrome's on-device model is unavailable. */
  allowCloudCompilerFallback: boolean;
  /** Absolute conservation tolerance. */
  conservationEpsilon: number;
  /** Cloud model id for Stage 3 (and for the PREFER_ON_DEVICE fallback). */
  cloudModel: string;
  /** Hard cap on accepted+rejected integrator steps. */
  maxSimulationSteps: number;
  /** Abort an on-device model call after this long (ms); the run fails with LOCAL_TIMEOUT. */
  localCompileTimeoutMs: number;
}

export const DEFAULT_RUNTIME_CONFIG: Readonly<RuntimeConfig> = Object.freeze({
  maxLocalRetries: 2,
  odeStepSize: 0.05,
  strictConservationMode: true,
  allowCloudCompilerFallback: false,
  conservationEpsilon: DEFAULT_EPSILON,
  cloudModel: 'gemini-3.8-flash',
  maxSimulationSteps: 200_000,
  localCompileTimeoutMs: 180_000,
});
