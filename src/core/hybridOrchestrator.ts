/**
 * Three-stage hybrid inference state machine.
 *
 *   IDLE ─► LOCAL_COMPILE ─► DETERMINISTIC_GATE ─┬─► CLOUD_SYNTHESIS ─► COMPLETE
 *                 (ONLY_ON_DEVICE)        ▲      ├─► COMPLETE            (verified, local only)
 *                                         │      ├─► LOCAL_REPAIR ──┐    (≤ maxLocalRetries)
 *                                         └──────┼──────────────────┘
 *                                                └─► BLOCKED             (conservation still fails)
 *   any non-terminal ─► FAILED                                           (infrastructure error)
 *
 * Invariants (enforced by the transition table AND re-checked at the call site):
 *   I1  CLOUD_SYNTHESIS is reachable only from DETERMINISTIC_GATE with report.isValid === true.
 *   I2  No cloud-capable engine is ever invoked while the airgap is engaged.
 *   I3  An ONLY_ON_DEVICE engine whose SDK response says inferenceSource ≠ 'on_device' fails the run.
 *   I4  Only the verified graph (never raw input or model prose) is sent to the cloud.
 */

import { AirgapGuard, type AirgapAttempt } from './airgap';
import {
  InferenceSourceMismatchError,
  type DeviceCapabilityReport,
  type InferenceEngine,
  type InferenceModeTag,
  type InferenceRequest,
  type InferenceResult,
  type InferenceSourceTag,
  type TokenUsage,
} from './ports';
import {
  buildVerifiedGraph,
  compilePrompt,
  compileSystemPrompt,
  repairPrompt,
  SYNTHESIS_SYSTEM,
  synthesisPrompt,
  type SynthesisFocus,
} from './prompts';
import {
  COMPACT_REACTION_SCHEMA,
  FLUX_COMPILE_SCHEMA,
  normalizeFluxCompile,
  normalizeReactionCompile,
  normalizeSynthesis,
  parseModelJson,
  REACTION_COMPILE_SCHEMA,
  SYNTHESIS_SCHEMA,
  type SynthesisResult,
} from './schema';
import { verifyNetwork } from './solver';
import type { ReactionOrFluxNetwork, RuntimeConfig, TelemetryPayload, VerificationReport, Violation } from './types';

// ───────────────────────────── State machine ─────────────────────────────

export type PipelineStage = 'IDLE' | 'LOCAL_COMPILE' | 'DETERMINISTIC_GATE' | 'LOCAL_REPAIR' | 'CLOUD_SYNTHESIS' | 'COMPLETE' | 'BLOCKED' | 'FAILED';

export const TRANSITIONS: Readonly<Record<PipelineStage, readonly PipelineStage[]>> = Object.freeze({
  IDLE: ['LOCAL_COMPILE', 'FAILED'],
  LOCAL_COMPILE: ['DETERMINISTIC_GATE', 'FAILED'],
  DETERMINISTIC_GATE: ['LOCAL_REPAIR', 'CLOUD_SYNTHESIS', 'COMPLETE', 'BLOCKED', 'FAILED'],
  LOCAL_REPAIR: ['DETERMINISTIC_GATE', 'FAILED'],
  CLOUD_SYNTHESIS: ['COMPLETE', 'FAILED'],
  COMPLETE: [],
  BLOCKED: [],
  FAILED: [],
});

export class IllegalTransitionError extends Error {
  constructor(readonly from: PipelineStage, readonly to: PipelineStage) {
    super(`Illegal pipeline transition ${from} → ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function assertTransition(from: PipelineStage, to: PipelineStage): void {
  if (!TRANSITIONS[from].includes(to)) throw new IllegalTransitionError(from, to);
}

// ───────────────────────────── Public types ─────────────────────────────

export type RunStatus = 'VERIFIED_LOCAL' | 'SYNTHESIZED' | 'SYNTHESIS_FAILED' | 'BLOCKED' | 'FAILED';

export type RunErrorCode =
  | 'LOCAL_MODEL_UNAVAILABLE'
  | 'INFERENCE_SOURCE_MISMATCH'
  | 'ENGINE_ERROR'
  | 'ABORTED'
  | 'LOCAL_TIMEOUT'
  | 'INVARIANT_VIOLATION';

export interface StageRecord {
  stage: PipelineStage;
  attempt: number;
  startedAt: number;
  latencyMs: number;
  outcome: 'ok' | 'rejected' | 'error' | 'skipped';
  detail: string;
  engineId?: string;
  mode?: InferenceModeTag;
  inferenceSource?: InferenceSourceTag;
  usage?: TokenUsage;
  violationCount?: number;
  /** Set when the engine is a deterministic replay, never a real model. */
  simulated?: boolean;
  /** Gate records: the blocking violations of that attempt (first 12), for audit and UI. */
  violations?: Violation[];
}

export interface CloudEligibility {
  eligible: boolean;
  reasons: string[];
}

export interface RunRequest {
  payload: TelemetryPayload;
  /** Judge control: block every page-script network channel for the whole run. */
  forceAirgapOffline?: boolean;
  /** Request Stage 3. `null`/absent ⇒ stop after local verification. */
  synthesis?: SynthesisFocus | null;
  signal?: AbortSignal;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  finalStage: PipelineStage;
  startedAt: number;
  totalLatencyMs: number;
  domain: TelemetryPayload['domain'];
  compileEngine: { id: string; mode: InferenceModeTag; usedCloudFallback: boolean } | null;
  /** Number of compile calls (1 + repairs). */
  compileAttempts: number;
  network: ReactionOrFluxNetwork | null;
  verification: VerificationReport | null;
  /** Violations from the last gate evaluation (empty when verified). */
  violations: Violation[];
  synthesis: SynthesisResult | null;
  cloud: { eligibility: CloudEligibility; calls: number; usage: TokenUsage | null };
  airgap: { engaged: boolean; blockedAttempts: AirgapAttempt[] };
  capability: DeviceCapabilityReport | null;
  trace: StageRecord[];
  error: { code: RunErrorCode; message: string } | null;
}

export type OrchestratorEvent =
  | { type: 'stage'; runId: string; stage: PipelineStage }
  | { type: 'record'; runId: string; record: StageRecord }
  | { type: 'complete'; runId: string; result: RunResult };

export interface OrchestratorDeps {
  /** Firebase AI Logic model with mode ONLY_ON_DEVICE. */
  localCompiler: InferenceEngine;
  /** Optional PREFER_ON_DEVICE model, used only if Remote Config allows cloud fallback. */
  fallbackCompiler?: InferenceEngine;
  /** Firebase AI Logic model with mode ONLY_IN_CLOUD. */
  cloudSynthesizer?: InferenceEngine;
  probeCapabilities: () => Promise<DeviceCapabilityReport>;
  getConfig: () => RuntimeConfig;
  isOnline: () => boolean;
  airgap?: AirgapGuard;
  now?: () => number;
  newRunId?: () => string;
  onEvent?: (event: OrchestratorEvent) => void;
}

const EXPECTED_SOURCE: Partial<Record<InferenceModeTag, InferenceSourceTag>> = {
  only_on_device: 'on_device',
  only_in_cloud: 'in_cloud',
};

class AbortedError extends Error {
  constructor() {
    super('Run aborted');
    this.name = 'AbortedError';
  }
}

/** A local (on-device) model call exceeded RuntimeConfig.localCompileTimeoutMs. */
export class LocalTimeoutError extends Error {
  constructor(readonly engineId: string, readonly timeoutMs: number) {
    super(`On-device model ${engineId} did not answer within ${Math.round(timeoutMs / 1000)} s; the call was aborted.`);
    this.name = 'LocalTimeoutError';
  }
}

const LOCAL_MODES: ReadonlySet<InferenceModeTag> = new Set(['only_on_device', 'prefer_on_device']);

interface GateOutcome {
  network: ReactionOrFluxNetwork | null;
  report: VerificationReport | null;
  violations: Violation[];
  /** Best canonical form of the model output, fed back on repair. */
  echo: string;
}

const addUsage = (a: TokenUsage | null, b: TokenUsage): TokenUsage => ({
  promptTokens: (a?.promptTokens ?? 0) + (b.promptTokens ?? 0),
  outputTokens: (a?.outputTokens ?? 0) + (b.outputTokens ?? 0),
  totalTokens: (a?.totalTokens ?? 0) + (b.totalTokens ?? 0),
  estimated: (a?.estimated ?? false) || b.estimated,
});

let runCounter = 0;
const defaultRunId = (): string => `run_${Date.now().toString(36)}_${(runCounter++).toString(36)}`;

// ───────────────────────────── Orchestrator ─────────────────────────────

export class HybridOrchestrator {
  private readonly airgap: AirgapGuard;
  private readonly now: () => number;

  constructor(private readonly deps: OrchestratorDeps) {
    this.airgap = deps.airgap ?? new AirgapGuard();
    this.now = deps.now ?? (() => performance.now());
  }

  async run(req: RunRequest): Promise<RunResult> {
    const runId = (this.deps.newRunId ?? defaultRunId)();
    const airgapped = req.forceAirgapOffline === true;
    const attemptsBefore = this.airgap.attempts.length;
    const startedAt = this.now();
    // Snapshot config once: a Remote Config update mid-run must not change gate semantics.
    const cfg: RuntimeConfig = { ...this.deps.getConfig() };
    const trace: StageRecord[] = [];
    let stage: PipelineStage = 'IDLE';

    const emit = (e: OrchestratorEvent): void => {
      try {
        this.deps.onEvent?.(e);
      } catch {
        /* observers must never break the pipeline */
      }
    };
    const go = (to: PipelineStage): void => {
      assertTransition(stage, to);
      stage = to;
      emit({ type: 'stage', runId, stage });
    };
    const record = (r: StageRecord): void => {
      trace.push(r);
      emit({ type: 'record', runId, record: r });
    };
    const checkAbort = (): void => {
      if (req.signal?.aborted) throw new AbortedError();
    };

    const result: RunResult = {
      runId,
      status: 'FAILED',
      finalStage: 'FAILED',
      startedAt,
      totalLatencyMs: 0,
      domain: req.payload.domain,
      compileEngine: null,
      compileAttempts: 0,
      network: null,
      verification: null,
      violations: [],
      synthesis: null,
      cloud: { eligibility: { eligible: false, reasons: [] }, calls: 0, usage: null },
      airgap: { engaged: airgapped, blockedAttempts: [] },
      capability: null,
      trace,
      error: null,
    };

    const callEngine = async (engine: InferenceEngine, request: InferenceRequest, attempt: number): Promise<InferenceResult> => {
      checkAbort();
      const t0 = this.now();
      // On-device calls get a hard time limit: a stalled local model must fail the run visibly,
      // never leave it hanging. The engine is aborted through its AbortSignal.
      const limit = LOCAL_MODES.has(engine.mode) ? cfg.localCompileTimeoutMs : 0;
      const ctrl = new AbortController();
      const onOuterAbort = (): void => ctrl.abort();
      req.signal?.addEventListener('abort', onOuterAbort, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let res: InferenceResult;
      try {
        const call = engine.generate({ ...request, signal: ctrl.signal });
        res =
          limit > 0
            ? await Promise.race([
                call,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    ctrl.abort();
                    reject(new LocalTimeoutError(engine.id, limit));
                  }, limit);
                }),
              ])
            : await call;
      } catch (e) {
        if (e instanceof LocalTimeoutError) {
          record({ stage, attempt, startedAt: t0, latencyMs: this.now() - t0, engineId: engine.id, mode: engine.mode, outcome: 'error', detail: e.message });
        }
        throw e;
      } finally {
        if (timer) clearTimeout(timer);
        req.signal?.removeEventListener('abort', onOuterAbort);
      }
      const latencyMs = this.now() - t0;
      const expected = EXPECTED_SOURCE[engine.mode];
      const base = {
        stage,
        attempt,
        startedAt: t0,
        latencyMs,
        engineId: engine.id,
        mode: engine.mode,
        usage: res.usage,
        ...(res.source ? { inferenceSource: res.source } : {}),
        ...(engine.simulated ? { simulated: true } : {}),
      };
      if (expected !== undefined && res.source !== expected) {
        record({ ...base, outcome: 'error', detail: `inferenceSource mismatch: expected ${expected}, got ${res.source ?? 'undefined'}` });
        throw new InferenceSourceMismatchError(expected, res.source, engine.id);
      }
      record({ ...base, outcome: 'ok', detail: `${request.task} via ${engine.mode} (${res.source ?? 'unknown source'})` });
      return res;
    };

    if (airgapped) this.airgap.engage();
    try {
      const caps = await this.deps.probeCapabilities();
      result.capability = caps;
      const online = !airgapped && this.deps.isOnline();

      go('LOCAL_COMPILE');
      const engine = this.selectCompiler(caps, cfg, airgapped, online);
      if (!engine) {
        record({ stage, attempt: 0, startedAt: this.now(), latencyMs: 0, outcome: 'error', detail: `on-device model ${caps.availability}; cloud fallback not permitted` });
        go('FAILED');
        result.error = {
          code: 'LOCAL_MODEL_UNAVAILABLE',
          message: [`On-device model is "${caps.availability}".`, ...caps.reasons, ...(airgapped ? ['Airgap engaged: cloud fallback disabled.'] : [])].join(' '),
        };
        return this.finish(result, stage, attemptsBefore, startedAt, emit);
      }
      result.compileEngine = { id: engine.id, mode: engine.mode, usedCloudFallback: engine !== this.deps.localCompiler };

      // On-device engines get the compact reaction contract (≈2.5× less to generate); the gate accepts both.
      const compact = req.payload.domain === 'reaction' && LOCAL_MODES.has(engine.mode);
      const schema = req.payload.domain === 'reaction' ? (compact ? COMPACT_REACTION_SCHEMA : REACTION_COMPILE_SCHEMA) : FLUX_COMPILE_SCHEMA;
      const system = compileSystemPrompt(req.payload.domain, compact);
      let response = await callEngine(engine, { task: 'compile', system, prompt: compilePrompt(req.payload), schema }, 0);
      result.compileAttempts = 1;

      let gate: GateOutcome;
      for (let attempt = 0; ; attempt++) {
        go('DETERMINISTIC_GATE');
        checkAbort();
        const t0 = this.now();
        gate = this.gate(response.text, req.payload, runId, cfg);
        const errors = gate.violations.filter((v) => v.severity === 'error').length;
        record({
          stage,
          attempt,
          startedAt: t0,
          latencyMs: this.now() - t0,
          outcome: gate.report?.isValid ? 'ok' : 'rejected',
          detail: gate.report?.isValid ? 'conservation verified (Δ = 0), trajectory admissible' : `${errors} blocking violation(s)`,
          violationCount: gate.violations.length,
          ...(gate.report?.isValid ? {} : { violations: gate.violations.filter((v) => v.severity === 'error').slice(0, 12) }),
        });
        result.network = gate.network;
        result.verification = gate.report;
        result.violations = gate.report?.isValid ? [] : gate.violations;
        if (gate.report?.isValid) break;
        if (attempt >= cfg.maxLocalRetries) {
          go('BLOCKED');
          result.status = 'BLOCKED';
          result.cloud.eligibility = { eligible: false, reasons: [`conservation still violated after ${attempt} local repair attempt(s)`] };
          return this.finish(result, stage, attemptsBefore, startedAt, emit);
        }
        go('LOCAL_REPAIR');
        response = await callEngine(engine, { task: 'repair', system, prompt: repairPrompt(gate.echo, gate.violations), schema }, attempt + 1);
        result.compileAttempts++;
      }

      const report = gate.report!;
      const eligibility = this.cloudEligibility(report, airgapped, online, req.synthesis ?? null);
      result.cloud.eligibility = eligibility;
      if (!eligibility.eligible) {
        record({ stage: 'CLOUD_SYNTHESIS', attempt: 0, startedAt: this.now(), latencyMs: 0, outcome: 'skipped', detail: eligibility.reasons.join('; ') });
        go('COMPLETE');
        result.status = 'VERIFIED_LOCAL';
        return this.finish(result, stage, attemptsBefore, startedAt, emit);
      }

      go('CLOUD_SYNTHESIS');
      // I1/I2 re-checked at the call site (defence in depth against future refactors).
      if (!report.isValid || airgapped || this.airgap.engaged || !this.deps.cloudSynthesizer) {
        throw Object.assign(new Error('cloud synthesis invariant violated'), { invariant: true });
      }
      try {
        const graph = buildVerifiedGraph(report);
        const res = await callEngine(
          this.deps.cloudSynthesizer,
          { task: 'synthesize', system: SYNTHESIS_SYSTEM, prompt: synthesisPrompt(graph, req.synthesis!), schema: SYNTHESIS_SCHEMA },
          0,
        );
        result.cloud.calls = 1;
        result.cloud.usage = addUsage(null, res.usage);
        const parsed = parseModelJson(res.text);
        const norm = parsed.ok ? normalizeSynthesis(parsed.value) : null;
        if (norm?.ok) {
          result.synthesis = norm.synthesis;
          result.status = 'SYNTHESIZED';
        } else {
          result.status = 'SYNTHESIS_FAILED';
          result.error = { code: 'ENGINE_ERROR', message: parsed.ok ? 'cloud synthesis did not match SYNTHESIS_SCHEMA' : parsed.error };
        }
      } catch (e) {
        if (e instanceof AbortedError) throw e;
        result.cloud.calls = Math.max(result.cloud.calls, 1);
        result.status = 'SYNTHESIS_FAILED';
        result.error = { code: e instanceof InferenceSourceMismatchError ? 'INFERENCE_SOURCE_MISMATCH' : 'ENGINE_ERROR', message: (e as Error).message };
      }
      go('COMPLETE');
      return this.finish(result, stage, attemptsBefore, startedAt, emit);
    } catch (e) {
      if (TRANSITIONS[stage].includes('FAILED')) go('FAILED');
      result.status = 'FAILED';
      result.error = {
        code:
          e instanceof AbortedError
            ? 'ABORTED'
            : e instanceof LocalTimeoutError
              ? 'LOCAL_TIMEOUT'
              : e instanceof InferenceSourceMismatchError
              ? 'INFERENCE_SOURCE_MISMATCH'
              : (e as { invariant?: boolean }).invariant
                ? 'INVARIANT_VIOLATION'
                : 'ENGINE_ERROR',
        message: (e as Error).message,
      };
      return this.finish(result, stage, attemptsBefore, startedAt, emit);
    } finally {
      if (airgapped) this.airgap.disengage();
    }
  }

  /** Pure decision: which compiler may run. Never selects a cloud-capable engine under airgap. */
  selectCompiler(caps: DeviceCapabilityReport, cfg: RuntimeConfig, airgapped: boolean, online: boolean): InferenceEngine | null {
    // A simulated (replay) compiler has no hardware dependency and never touches the network.
    if (this.deps.localCompiler.simulated) return this.deps.localCompiler;
    if (caps.ready && caps.availability === 'available') return this.deps.localCompiler;
    if (!airgapped && online && cfg.allowCloudCompilerFallback && this.deps.fallbackCompiler) return this.deps.fallbackCompiler;
    return null;
  }

  /** Pure decision: may Stage 3 run? Every unmet condition is reported. */
  cloudEligibility(report: VerificationReport, airgapped: boolean, online: boolean, focus: SynthesisFocus | null): CloudEligibility {
    const reasons: string[] = [];
    if (!report.isValid) reasons.push('deterministic gate did not pass');
    if (airgapped) reasons.push('airgap engaged');
    else if (!online) reasons.push('device offline');
    if (focus === null) reasons.push('synthesis not requested');
    if (!this.deps.cloudSynthesizer) reasons.push('no cloud synthesizer configured');
    return { eligible: reasons.length === 0, reasons };
  }

  private gate(text: string, payload: TelemetryPayload, runId: string, cfg: RuntimeConfig): GateOutcome {
    const parsed = parseModelJson(text);
    if (!parsed.ok) {
      return {
        network: null,
        report: null,
        violations: [{ code: 'SCHEMA', severity: 'error', target: '$', message: parsed.error }],
        echo: text.slice(0, 4000),
      };
    }
    const echo = JSON.stringify(parsed.value);
    const id = payload.id ?? runId;
    const norm = payload.domain === 'reaction' ? normalizeReactionCompile(parsed.value, id) : normalizeFluxCompile(parsed.value, id);
    if (!norm.ok) return { network: null, report: null, violations: norm.violations, echo };
    const report = verifyNetwork(norm.network, cfg);
    return { network: norm.network, report, violations: report.violations, echo };
  }

  private finish(
    result: RunResult,
    stage: PipelineStage,
    attemptsBefore: number,
    startedAt: number,
    emit: (e: OrchestratorEvent) => void,
  ): RunResult {
    result.finalStage = stage;
    result.totalLatencyMs = this.now() - startedAt;
    result.airgap.blockedAttempts = this.airgap.attempts.slice(attemptsBefore);
    result.cloud.usage = result.cloud.usage ?? null;
    emit({ type: 'complete', runId: result.runId, result });
    return result;
  }
}
