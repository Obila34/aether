/**
 * Reactive telemetry store (Zustand vanilla — framework-agnostic, no UI coupling).
 * The future HUD subscribes with `telemetryStore.subscribe(...)` or `useStore(telemetryStore, …)`.
 */

import { createStore, type StoreApi } from 'zustand/vanilla';
import type { OrchestratorEvent, PipelineStage, RunResult, StageRecord } from '../core/hybridOrchestrator';
import type { DeviceCapabilityReport, InferenceSourceTag } from '../core/ports';
import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig } from '../core/types';

export type ConservationStatus = 'unknown' | 'verifying' | 'verified' | 'violated';

export interface TelemetryState {
  online: boolean;
  airgap: boolean;
  stage: PipelineStage;
  runId: string | null;
  inferenceSource: InferenceSourceTag | null;
  /** Wall-clock latency of the most recent model call (ms, performance.now()). */
  lastLatencyMs: number | null;
  /** Running totals for the active run. */
  tokens: { prompt: number; output: number; total: number; estimated: boolean };
  cloudCalls: number;
  conservation: ConservationStatus;
  violationCount: number;
  capability: DeviceCapabilityReport | null;
  config: RuntimeConfig;
  lastResult: RunResult | null;
  /** Ring buffer of recent stage records (audit log feed). */
  log: Array<StageRecord & { runId: string }>;
}

export interface TelemetryActions {
  setOnline(online: boolean): void;
  setAirgap(on: boolean): void;
  setCapability(c: DeviceCapabilityReport): void;
  setConfig(c: RuntimeConfig): void;
  ingest(e: OrchestratorEvent): void;
  reset(): void;
}

export type TelemetryStore = TelemetryState & TelemetryActions;

export const LOG_CAPACITY = 200;

const initial = (online: boolean): TelemetryState => ({
  online,
  airgap: false,
  stage: 'IDLE',
  runId: null,
  inferenceSource: null,
  lastLatencyMs: null,
  tokens: { prompt: 0, output: 0, total: 0, estimated: false },
  cloudCalls: 0,
  conservation: 'unknown',
  violationCount: 0,
  capability: null,
  config: { ...DEFAULT_RUNTIME_CONFIG },
  lastResult: null,
  log: [],
});

export function createTelemetryStore(online = typeof navigator === 'undefined' ? true : navigator.onLine !== false): StoreApi<TelemetryStore> {
  return createStore<TelemetryStore>()((set, get) => ({
    ...initial(online),
    setOnline: (o) => set({ online: o }),
    setAirgap: (on) => set({ airgap: on }),
    setCapability: (c) => set({ capability: c }),
    setConfig: (c) => set({ config: c }),
    reset: () => set({ ...initial(get().online), airgap: get().airgap, capability: get().capability, config: get().config }),
    ingest: (e) => {
      switch (e.type) {
        case 'stage': {
          const fresh = e.runId !== get().runId;
          set({
            stage: e.stage,
            runId: e.runId,
            ...(fresh ? { tokens: { prompt: 0, output: 0, total: 0, estimated: false }, cloudCalls: 0, violationCount: 0, inferenceSource: null, lastLatencyMs: null } : {}),
            ...(e.stage === 'DETERMINISTIC_GATE' ? { conservation: 'verifying' as const } : {}),
          });
          return;
        }
        case 'record': {
          const r = e.record;
          const s = get();
          const patch: Partial<TelemetryState> = { log: [...s.log, { ...r, runId: e.runId }].slice(-LOG_CAPACITY) };
          if (r.engineId !== undefined) {
            patch.lastLatencyMs = r.latencyMs;
            if (r.inferenceSource) patch.inferenceSource = r.inferenceSource;
            if (r.usage) {
              patch.tokens = {
                prompt: s.tokens.prompt + (r.usage.promptTokens ?? 0),
                output: s.tokens.output + (r.usage.outputTokens ?? 0),
                total: s.tokens.total + (r.usage.totalTokens ?? 0),
                estimated: s.tokens.estimated || r.usage.estimated,
              };
            }
            if (r.inferenceSource === 'in_cloud') patch.cloudCalls = s.cloudCalls + 1;
          }
          if (r.stage === 'DETERMINISTIC_GATE') {
            patch.conservation = r.outcome === 'ok' ? 'verified' : 'violated';
            patch.violationCount = r.violationCount ?? 0;
          }
          set(patch);
          return;
        }
        case 'complete':
          set({ lastResult: e.result, stage: e.result.finalStage });
          return;
      }
    },
  }));
}

/** App-wide singleton. Tests create isolated stores with createTelemetryStore(). */
export const telemetryStore = createTelemetryStore();

/** Mirror browser connectivity into the store. Returns an unsubscribe function. */
export function bindConnectivity(store: StoreApi<TelemetryStore>, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const on = (): void => store.getState().setOnline(true);
  const off = (): void => store.getState().setOnline(false);
  target.addEventListener('online', on);
  target.addEventListener('offline', off);
  return () => {
    target.removeEventListener('online', on);
    target.removeEventListener('offline', off);
  };
}
