import { describe, expect, it } from 'vitest';
import { HybridOrchestrator, type OrchestratorEvent, type RunResult } from '../../core/hybridOrchestrator';
import { DEFAULT_RUNTIME_CONFIG } from '../../core/types';
import { caps, HEXOKINASE_BROKEN, HEXOKINASE_COMPILE, RAW_HYPOTHESIS, scriptedEngine, SOIL_CARBON_COMPILE, SYNTHESIS_OK } from '../../core/__tests__/fixtures';
import { hasNestedArray, hasReservedKey, MAX_POINTS, safeFieldName, serializeRun } from '../persistence';
import { bindConnectivity, createTelemetryStore, LOG_CAPACITY } from '../telemetry';

async function run(local: unknown[], synth: boolean, onEvent?: (e: OrchestratorEvent) => void): Promise<RunResult> {
  const orch = new HybridOrchestrator({
    localCompiler: scriptedEngine('nano.only_on_device', 'only_on_device', local),
    cloudSynthesizer: scriptedEngine('gemini.only_in_cloud', 'only_in_cloud', [SYNTHESIS_OK]),
    probeCapabilities: async () => caps(),
    getConfig: () => DEFAULT_RUNTIME_CONFIG,
    isOnline: () => true,
    onEvent,
  });
  return orch.run({ payload: { kind: 'hypothesis', domain: 'reaction', text: RAW_HYPOTHESIS }, synthesis: synth ? 'protocol_generation' : null });
}

describe('telemetry store', () => {
  it('tracks inferenceSource, latency, tokens and conservation status across a hybrid run', async () => {
    const store = createTelemetryStore(true);
    const seen: string[] = [];
    store.subscribe((s) => seen.push(`${s.stage}:${s.conservation}:${s.inferenceSource}`));
    await run([HEXOKINASE_BROKEN, HEXOKINASE_COMPILE], true, (e) => store.getState().ingest(e));
    const s = store.getState();
    expect(s.stage).toBe('COMPLETE');
    expect(s.conservation).toBe('verified');
    expect(s.inferenceSource).toBe('in_cloud');
    expect(s.cloudCalls).toBe(1);
    // 2 on-device calls (estimated 300 each) + 1 cloud call (800 exact)
    expect(s.tokens).toEqual({ prompt: 700, output: 700, total: 1400, estimated: true });
    expect(s.lastResult?.status).toBe('SYNTHESIZED');
    expect(seen).toContain('DETERMINISTIC_GATE:violated:on_device');
    expect(seen).toContain('LOCAL_REPAIR:violated:on_device');
    expect(s.log.map((r) => r.stage)).toEqual(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'LOCAL_REPAIR', 'DETERMINISTIC_GATE', 'CLOUD_SYNTHESIS']);
  });

  it('caps the audit log ring buffer', () => {
    const store = createTelemetryStore(true);
    for (let i = 0; i < LOG_CAPACITY + 50; i++) {
      store.getState().ingest({ type: 'record', runId: 'r', record: { stage: 'DETERMINISTIC_GATE', attempt: i, startedAt: 0, latencyMs: 1, outcome: 'ok', detail: '' } });
    }
    expect(store.getState().log).toHaveLength(LOG_CAPACITY);
    expect(store.getState().log[0]!.attempt).toBe(50);
  });

  it('mirrors online/offline events', () => {
    const store = createTelemetryStore(true);
    const target = new EventTarget();
    const unbind = bindConnectivity(store, target as unknown as Window);
    target.dispatchEvent(new Event('offline'));
    expect(store.getState().online).toBe(false);
    target.dispatchEvent(new Event('online'));
    expect(store.getState().online).toBe(true);
    unbind();
    target.dispatchEvent(new Event('offline'));
    expect(store.getState().online).toBe(true);
  });
});

describe('Firestore serialisation', () => {
  it('produces a Firestore-legal document (no nested arrays, no undefined, bounded size)', async () => {
    const r = await run([HEXOKINASE_COMPILE], true);
    const docData = serializeRun(r, 'uid_1');
    expect(hasNestedArray(docData)).toBe(false);
    expect(JSON.stringify(docData)).not.toContain('undefined');
    expect(docData.trajectory!.t.length).toBeLessThanOrEqual(MAX_POINTS);
    expect(Object.keys(docData.trajectory!.series)).toEqual(r.verification!.trajectory!.variables);
    expect(docData.audit.stoichiometricRows[0]).toEqual({ GLCt: 1, HK: -1 });
    expect(docData).toMatchObject({ ownerUid: 'uid_1', isValid: true, status: 'SYNTHESIZED', schemaVersion: 1 });
    expect(new TextEncoder().encode(JSON.stringify(docData)).length).toBeLessThan(1_000_000);
  });

  it('renames Firestore-reserved keys such as the flux reservoir __external__', async () => {
    const orch = new HybridOrchestrator({
      localCompiler: scriptedEngine('nano.only_on_device', 'only_on_device', [SOIL_CARBON_COMPILE]),
      probeCapabilities: async () => caps(),
      getConfig: () => DEFAULT_RUNTIME_CONFIG,
      isOnline: () => true,
    });
    const r = await orch.run({ payload: { kind: 'sensor_log', domain: 'flux', text: 'tower log' } });
    expect(r.status).toBe('VERIFIED_LOCAL');
    const docData = serializeRun(r, 'uid_1');
    expect(hasReservedKey(docData)).toBe(false);
    expect(hasNestedArray(docData)).toBe(false);
    expect(Object.keys(docData.trajectory!.series)).toContain('_external_');
    expect(safeFieldName('__external__')).toBe('_external_');
    expect(safeFieldName('glc')).toBe('glc');
  });

  it('refuses to persist an unverified run', async () => {
    const r = await run([HEXOKINASE_BROKEN], false);
    expect(r.status).toBe('BLOCKED');
    expect(() => serializeRun(r, 'uid_1')).toThrow(/only verified runs/);
  });

  it('hasNestedArray detects violations', () => {
    expect(hasNestedArray({ a: [[1]] })).toBe(true);
    expect(hasNestedArray({ a: [{ b: [1] }] })).toBe(false);
  });
});
