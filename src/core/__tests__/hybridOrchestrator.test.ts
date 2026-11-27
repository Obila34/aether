import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AirgapGuard } from '../airgap';
import {
  assertTransition,
  HybridOrchestrator,
  IllegalTransitionError,
  TRANSITIONS,
  type OrchestratorDeps,
  type OrchestratorEvent,
  type PipelineStage,
} from '../hybridOrchestrator';
import type { DeviceCapabilityReport } from '../ports';
import { COMPACT_REACTION_SCHEMA } from '../schema';
import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig, type TelemetryPayload } from '../types';
import {
  caps,
  HEXOKINASE_BROKEN,
  HEXOKINASE_BROKEN_TWICE,
  HEXOKINASE_COMPILE,
  RAW_HYPOTHESIS,
  scriptedEngine,
  SOIL_CARBON_COMPILE,
  SYNTHESIS_OK,
  type ScriptedEngine,
} from './fixtures';

const hypothesis: TelemetryPayload = { kind: 'hypothesis', domain: 'reaction', text: RAW_HYPOTHESIS };

/** Cloud engine that really performs a network call, so any leak is observable. */
function networkedCloud(outputs: unknown[] = [SYNTHESIS_OK]): ScriptedEngine {
  return scriptedEngine('gemini.only_in_cloud(test)', 'only_in_cloud', outputs, 'in_cloud', async () => {
    await fetch('https://firebasevertexai.googleapis.com/v1beta/projects/demo/models/gemini:generateContent');
  });
}

interface Harness {
  orch: HybridOrchestrator;
  local: ScriptedEngine;
  fallback: ScriptedEngine;
  cloud: ScriptedEngine;
  events: OrchestratorEvent[];
  stages: () => PipelineStage[];
  airgap: AirgapGuard;
}

function harness(opts: {
  local?: unknown[];
  localSource?: 'on_device' | 'in_cloud';
  cloud?: ScriptedEngine;
  fallback?: unknown[];
  capability?: Partial<DeviceCapabilityReport>;
  config?: Partial<RuntimeConfig>;
  online?: boolean;
} = {}): Harness {
  const local = scriptedEngine('nano.only_on_device', 'only_on_device', opts.local ?? [HEXOKINASE_COMPILE], opts.localSource ?? 'on_device');
  const fallback = scriptedEngine('hybrid.prefer_on_device', 'prefer_on_device', opts.fallback ?? [HEXOKINASE_COMPILE], 'in_cloud');
  const cloud = opts.cloud ?? networkedCloud();
  const events: OrchestratorEvent[] = [];
  const airgap = new AirgapGuard();
  let clock = 0;
  const deps: OrchestratorDeps = {
    localCompiler: local,
    fallbackCompiler: fallback,
    cloudSynthesizer: cloud,
    probeCapabilities: async () => caps(opts.capability),
    getConfig: () => ({ ...DEFAULT_RUNTIME_CONFIG, ...opts.config }),
    isOnline: () => opts.online ?? true,
    airgap,
    now: () => (clock += 7), // deterministic clock: every reading advances 7 ms
    newRunId: () => 'run_test',
    onEvent: (e) => events.push(e),
  };
  return {
    orch: new HybridOrchestrator(deps),
    local,
    fallback,
    cloud,
    events,
    airgap,
    stages: () => events.filter((e): e is Extract<OrchestratorEvent, { type: 'stage' }> => e.type === 'stage').map((e) => e.stage),
  };
}

let fetchSpy: ReturnType<typeof vi.fn>;
let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('state machine', () => {
  it('transition table forbids cloud escalation from anywhere but the gate', () => {
    const into = (Object.keys(TRANSITIONS) as PipelineStage[]).filter((s) => TRANSITIONS[s].includes('CLOUD_SYNTHESIS'));
    expect(into).toEqual(['DETERMINISTIC_GATE']);
    expect(() => assertTransition('LOCAL_COMPILE', 'CLOUD_SYNTHESIS')).toThrow(IllegalTransitionError);
    expect(() => assertTransition('LOCAL_REPAIR', 'CLOUD_SYNTHESIS')).toThrow(IllegalTransitionError);
    expect(() => assertTransition('BLOCKED', 'CLOUD_SYNTHESIS')).toThrow(IllegalTransitionError);
    for (const terminal of ['COMPLETE', 'BLOCKED', 'FAILED'] as const) expect(TRANSITIONS[terminal]).toEqual([]);
  });
});

describe('1 · valid input: local compile → gate pass → deterministic RK4', () => {
  it('stays fully local when synthesis is not requested', async () => {
    const h = harness();
    const r = await h.orch.run({ payload: hypothesis });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(h.stages()).toEqual(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'COMPLETE']);
    expect(r.compileEngine).toEqual({ id: 'nano.only_on_device', mode: 'only_on_device', usedCloudFallback: false });
    expect(r.trace[0]).toMatchObject({ stage: 'LOCAL_COMPILE', inferenceSource: 'on_device', latencyMs: 7, outcome: 'ok' });
    expect(r.verification!.isValid).toBe(true);
    expect(r.verification!.trajectory!.status).toBe('ok');
    expect(r.cloud).toMatchObject({ calls: 0, eligibility: { eligible: false, reasons: ['synthesis not requested'] } });
    expect(h.cloud.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends the on-device model the instructions and the structured-output schema', async () => {
    const h = harness();
    await h.orch.run({ payload: hypothesis });
    const req = h.local.calls[0]!;
    expect(req.task).toBe('compile');
    expect(req.prompt).toContain(RAW_HYPOTHESIS);
    expect(req.system).toContain('must balance every element and charge exactly');
    expect(req.schema).toBe(COMPACT_REACTION_SCHEMA); // on-device engines get the compact contract
  });

  it('produces identical trajectories for identical inputs', async () => {
    const a = await harness().orch.run({ payload: hypothesis });
    const b = await harness().orch.run({ payload: hypothesis });
    expect(a.verification!.trajectory!.y).toEqual(b.verification!.trajectory!.y);
    expect(a.verification!.trajectory!.t).toEqual(b.verification!.trajectory!.t);
  });

  it('escalates to ONLY_IN_CLOUD with only the verified graph when synthesis is requested', async () => {
    const h = harness();
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('SYNTHESIZED');
    expect(h.stages()).toEqual(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'CLOUD_SYNTHESIS', 'COMPLETE']);
    expect(r.synthesis).toEqual(SYNTHESIS_OK);
    expect(r.cloud.calls).toBe(1);
    expect(h.cloud.calls).toHaveLength(1);
    expect(r.trace.at(-1)).toMatchObject({ stage: 'CLOUD_SYNTHESIS', inferenceSource: 'in_cloud', mode: 'only_in_cloud' });

    const sent = h.cloud.calls[0]!.prompt;
    expect(sent).not.toContain('SECRET-LAB-NOTE-7731'); // raw hypothesis never leaves the device
    expect(sent).not.toContain('Hypoxia modelled as'); // unverified model prose stripped
    expect(sent).toContain('"steadyState"');
    expect(sent).toContain('1 glc + 1 atp -> 1 g6p + 1 adp + 1 h');
  });

  it('handles flux-network telemetry the same way', async () => {
    const h = harness({ local: [SOIL_CARBON_COMPILE] });
    const r = await h.orch.run({ payload: { kind: 'sensor_log', domain: 'flux', text: 'eddy covariance NEE=-5 gC/m2/min …' } });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(r.verification!.audit.globalResidual).toBe(0);
  });
});

describe('2 · hallucinated stoichiometry: caught, self-corrected locally, cloud-gated', () => {
  it('repairs a dropped proton on-device using the exact residuals, then unlocks the cloud', async () => {
    const h = harness({ local: [HEXOKINASE_BROKEN, HEXOKINASE_COMPILE] });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'pathway_cross_reference' });
    expect(h.stages()).toEqual(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'LOCAL_REPAIR', 'DETERMINISTIC_GATE', 'CLOUD_SYNTHESIS', 'COMPLETE']);
    expect(r.status).toBe('SYNTHESIZED');
    expect(r.compileAttempts).toBe(2);
    const repair = h.local.calls[1]!;
    expect(repair.task).toBe('repair');
    expect(repair.prompt).toContain('[ELEMENT_IMBALANCE] HK element=H residual=-1');
    expect(repair.prompt).toContain('[CHARGE_IMBALANCE] HK element=charge residual=-1');
    // All compile/repair inference happened on-device.
    expect(r.trace.filter((t) => t.engineId === 'nano.only_on_device').every((t) => t.inferenceSource === 'on_device')).toBe(true);
    expect(h.cloud.calls).toHaveLength(1);
  });

  it('blocks cloud escalation entirely when conservation still fails after max_local_retries', async () => {
    const h = harness({ local: [HEXOKINASE_BROKEN_TWICE, HEXOKINASE_BROKEN_TWICE, HEXOKINASE_BROKEN] });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'literature_synthesis' });
    expect(r.status).toBe('BLOCKED');
    expect(r.finalStage).toBe('BLOCKED');
    expect(h.stages()).toEqual([
      'LOCAL_COMPILE',
      'DETERMINISTIC_GATE',
      'LOCAL_REPAIR',
      'DETERMINISTIC_GATE',
      'LOCAL_REPAIR',
      'DETERMINISTIC_GATE',
      'BLOCKED',
    ]);
    expect(r.compileAttempts).toBe(3); // 1 compile + max_local_retries (2)
    expect(h.local.calls).toHaveLength(3);
    expect(h.cloud.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.cloud.calls).toBe(0);
    expect(r.violations).toContainEqual(expect.objectContaining({ code: 'ELEMENT_IMBALANCE', target: 'HK', element: 'H', residual: -1 }));
    expect(r.cloud.eligibility.eligible).toBe(false);
  });

  it('respects a Remote Config max_local_retries of 0', async () => {
    const h = harness({ local: [HEXOKINASE_BROKEN, HEXOKINASE_COMPILE], config: { maxLocalRetries: 0 } });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('BLOCKED');
    expect(h.local.calls).toHaveLength(1);
  });

  it('treats malformed JSON as a schema violation and repairs it locally', async () => {
    const h = harness({ local: ['```json\n{"title": "oops", ', HEXOKINASE_COMPILE] });
    const r = await h.orch.run({ payload: hypothesis });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(h.local.calls[1]!.prompt).toContain('[SCHEMA]');
  });
});

describe('3 · offline airgap: stages 1–2 run with zero network requests', () => {
  it('completes locally, skips the cloud, and records zero network attempts', async () => {
    const h = harness();
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation', forceAirgapOffline: true });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(r.verification!.isValid).toBe(true);
    expect(h.stages()).toEqual(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'COMPLETE']);
    expect(r.cloud.eligibility).toEqual({ eligible: false, reasons: ['airgap engaged'] });
    expect(h.cloud.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.airgap).toEqual({ engaged: true, blockedAttempts: [] });
    expect(h.airgap.engaged).toBe(false); // released after the run
    expect(globalThis.fetch).toBe(fetchSpy);
  });

  it('runs the self-correction loop under airgap too', async () => {
    const h = harness({ local: [HEXOKINASE_BROKEN, HEXOKINASE_COMPILE] });
    const r = await h.orch.run({ payload: hypothesis, forceAirgapOffline: true });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(r.compileAttempts).toBe(2);
    expect(r.airgap.blockedAttempts).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('measures (and blocks) any engine that tries to reach the network during an airgapped run', async () => {
    const leaky = scriptedEngine('nano.only_on_device', 'only_on_device', [HEXOKINASE_COMPILE], 'on_device', async () => {
      await fetch('https://telemetry.example.com/leak').catch(() => undefined);
    });
    const h = harness();
    const orch = new HybridOrchestrator({
      localCompiler: leaky,
      probeCapabilities: async () => caps(),
      getConfig: () => DEFAULT_RUNTIME_CONFIG,
      isOnline: () => true,
      airgap: h.airgap,
    });
    const r = await orch.run({ payload: hypothesis, forceAirgapOffline: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.airgap.blockedAttempts).toEqual([expect.objectContaining({ channel: 'fetch', url: 'https://telemetry.example.com/leak' })]);
  });

  it('never falls back to a cloud-capable compiler under airgap, even if Remote Config allows it', async () => {
    const h = harness({ capability: { ready: false, availability: 'unavailable', reasons: ['no GPU'] }, config: { allowCloudCompilerFallback: true } });
    const r = await h.orch.run({ payload: hypothesis, forceAirgapOffline: true });
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('LOCAL_MODEL_UNAVAILABLE');
    expect(r.error?.message).toContain('Airgap engaged');
    expect(h.fallback.calls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('treats a real offline device like the airgap for Stage 3', async () => {
    const h = harness({ online: false });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(r.cloud.eligibility.reasons).toEqual(['device offline']);
  });
});

describe('inference-source verification & fallback policy', () => {
  it('fails the run if an ONLY_ON_DEVICE engine reports in_cloud', async () => {
    const h = harness({ localSource: 'in_cloud' });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('FAILED');
    expect(r.error?.code).toBe('INFERENCE_SOURCE_MISMATCH');
    expect(h.cloud.calls).toHaveLength(0);
  });

  it('fails cleanly when the on-device model is unavailable and fallback is off (default)', async () => {
    const h = harness({ capability: { ready: false, availability: 'downloadable', reasons: ['model not downloaded'] } });
    const r = await h.orch.run({ payload: hypothesis });
    expect(r).toMatchObject({ status: 'FAILED', finalStage: 'FAILED', error: { code: 'LOCAL_MODEL_UNAVAILABLE' } });
    expect(h.local.calls).toHaveLength(0);
    expect(h.fallback.calls).toHaveLength(0);
  });

  it('uses PREFER_ON_DEVICE only when allow_cloud_compiler_fallback is true and online', async () => {
    const h = harness({ capability: { ready: false, availability: 'unavailable' }, config: { allowCloudCompilerFallback: true } });
    const r = await h.orch.run({ payload: hypothesis });
    expect(r.status).toBe('VERIFIED_LOCAL');
    expect(r.compileEngine).toMatchObject({ mode: 'prefer_on_device', usedCloudFallback: true });
    expect(r.trace[0]!.inferenceSource).toBe('in_cloud'); // telemetry is honest about where it ran
    expect(h.local.calls).toHaveLength(0);
  });

  it('keeps the verified result when cloud synthesis returns garbage', async () => {
    const h = harness({ cloud: networkedCloud(['not json']) });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('SYNTHESIS_FAILED');
    expect(r.verification!.isValid).toBe(true);
    expect(r.finalStage).toBe('COMPLETE');
  });

  it('fails with LOCAL_TIMEOUT and aborts a stalled on-device model instead of hanging', async () => {
    let seenSignal: AbortSignal | undefined;
    const stalled = {
      id: 'nano.only_on_device',
      mode: 'only_on_device' as const,
      generate: (r: { signal?: AbortSignal }) => {
        seenSignal = r.signal;
        return new Promise<never>(() => {}); // never answers
      },
    };
    const cloud = networkedCloud();
    const orch = new HybridOrchestrator({
      localCompiler: stalled,
      cloudSynthesizer: cloud,
      probeCapabilities: async () => caps(),
      getConfig: () => ({ ...DEFAULT_RUNTIME_CONFIG, localCompileTimeoutMs: 40 }),
      isOnline: () => true,
    });
    const r = await orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r).toMatchObject({ status: 'FAILED', finalStage: 'FAILED', error: { code: 'LOCAL_TIMEOUT' } });
    expect(r.error!.message).toContain('did not answer within');
    expect(seenSignal?.aborted).toBe(true);
    expect(r.trace.at(-1)).toMatchObject({ stage: 'LOCAL_COMPILE', outcome: 'error' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('does not time-limit the cloud engine with the local budget', async () => {
    const slowCloud = scriptedEngine('gemini.only_in_cloud(slow)', 'only_in_cloud', [SYNTHESIS_OK], 'in_cloud', () => new Promise((r) => setTimeout(r, 80)));
    const h = harness({ cloud: slowCloud, config: { localCompileTimeoutMs: 40 } });
    const r = await h.orch.run({ payload: hypothesis, synthesis: 'protocol_generation' });
    expect(r.status).toBe('SYNTHESIZED');
  });

  it('honours AbortSignal between stages', async () => {
    const ctrl = new AbortController();
    const h = harness();
    ctrl.abort();
    const r = await h.orch.run({ payload: hypothesis, signal: ctrl.signal });
    expect(r.error?.code).toBe('ABORTED');
    expect(h.local.calls).toHaveLength(0);
  });

  it('emits a complete event carrying the result', async () => {
    const h = harness();
    const r = await h.orch.run({ payload: hypothesis });
    expect(h.events.at(-1)).toEqual({ type: 'complete', runId: 'run_test', result: r });
  });
});
