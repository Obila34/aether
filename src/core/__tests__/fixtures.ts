/**
 * Shared test fixtures. `HEXOKINASE_COMPILE` is written in the exact REACTION_COMPILE_SCHEMA shape
 * that the on-device model returns, so orchestrator tests exercise the real normalisation path.
 */

import type { InferenceEngine, InferenceModeTag, InferenceRequest, InferenceResult, InferenceSourceTag, DeviceCapabilityReport } from '../ports';
import type { ReactionNetwork } from '../types';

export {
  HEXOKINASE_COMPILE,
  HEXOKINASE_BROKEN,
  HEXOKINASE_BROKEN_TWICE,
  RAW_HYPOTHESIS,
  SOIL_CARBON,
  SOIL_CARBON_COMPILE,
} from '../../scenarios/data';

export function simpleNetwork(overrides: Partial<ReactionNetwork> = {}): ReactionNetwork {
  return {
    kind: 'reaction',
    id: 'ab',
    title: 'A <-> B isomerisation',
    species: [
      { id: 'A', formula: 'C6H12O6', charge: 0, initialConcentration: 1 },
      { id: 'B', formula: 'C6H12O6', charge: 0, initialConcentration: 0 },
    ],
    reactions: [{ id: 'iso', reactants: [{ species: 'A', coefficient: 1 }], products: [{ species: 'B', coefficient: 1 }], rateLaw: { type: 'mass_action', kf: 1, kr: 0.5 } }],
    simulation: { tEnd: 20 },
    ...overrides,
  };
}

// ───────────────────────────── Fake engines ─────────────────────────────

export interface ScriptedEngine extends InferenceEngine {
  calls: InferenceRequest[];
}

export function scriptedEngine(
  id: string,
  mode: InferenceModeTag,
  outputs: Array<unknown | ((req: InferenceRequest) => unknown)>,
  source: InferenceSourceTag | undefined = mode === 'only_in_cloud' ? 'in_cloud' : 'on_device',
  sideEffect?: (req: InferenceRequest) => Promise<void> | void,
): ScriptedEngine {
  const calls: InferenceRequest[] = [];
  return {
    id,
    mode,
    calls,
    async generate(req): Promise<InferenceResult> {
      calls.push(req);
      await sideEffect?.(req);
      const next = outputs[Math.min(calls.length - 1, outputs.length - 1)];
      const value = typeof next === 'function' ? (next as (r: InferenceRequest) => unknown)(req) : next;
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return {
        text,
        source,
        usage:
          source === 'in_cloud'
            ? { promptTokens: 500, outputTokens: 300, totalTokens: 800, estimated: false }
            : { promptTokens: 100, outputTokens: 200, totalTokens: 300, estimated: true },
      };
    },
  };
}

export function caps(overrides: Partial<DeviceCapabilityReport> = {}): DeviceCapabilityReport {
  return {
    ready: true,
    availability: 'available',
    promptApiPresent: true,
    secureContext: true,
    chromeMajorVersion: 150,
    isChromeExtension: false,
    online: true,
    hardware: { deviceMemoryGb: 8, logicalCores: 8, storageQuotaGb: 100, webgpu: true },
    reasons: [],
    remediation: [],
    probedAt: '2026-11-27T00:00:00.000Z',
    probeLatencyMs: 1,
    ...overrides,
  };
}

export const SYNTHESIS_OK = {
  summary: 'Competitive 2-DG inhibition shifts the hexokinase step into the flux-controlling position.',
  mechanisticInsights: [{ claim: 'HK controls flux', basis: 'g6p steady state', confidence: 'medium' }],
  protocols: [
    {
      title: '2-DG titration',
      objective: 'Measure HK flux control coefficient',
      steps: ['Culture cells at 1% O2', 'Titrate 2-DG 0–5 mM', 'Measure lactate efflux'],
      readouts: ['lactate', 'G6P'],
      expectedOutcome: 'G6P falls with 2-DG as predicted by the verified steady state',
    },
  ],
  crossReferences: [{ topic: 'Warburg effect', relevance: 'hypoxic glycolytic flux' }],
  risks: ['2-DG is itself phosphorylated'],
};
