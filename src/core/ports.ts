/**
 * Ports (hexagonal architecture): the orchestrator depends on these interfaces only.
 * `src/firebase/aiEngines.ts` provides the Firebase AI Logic implementations; tests inject fakes.
 */

import type { JsonSchema } from './schema';

/**
 * Mirrors `InferenceSource` from `firebase/ai` exactly ('on_device' | 'in_cloud').
 * Note: the SDK's runtime values are lowercase — compare against these, never 'ON_DEVICE'.
 */
export type InferenceSourceTag = 'on_device' | 'in_cloud';

/** Mirrors `InferenceMode` from `firebase/ai`. */
export type InferenceModeTag = 'only_on_device' | 'prefer_on_device' | 'only_in_cloud' | 'prefer_in_cloud';

export interface TokenUsage {
  promptTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** True when counts are a chars/4 estimate (the on-device path returns no usageMetadata). */
  estimated: boolean;
}

export interface InferenceRequest {
  task: 'compile' | 'repair' | 'synthesize';
  /** Instructions. On-device: prepended to the prompt (the SDK ignores systemInstruction on-device). */
  system: string;
  prompt: string;
  /** Structured-output contract (JSON Schema). */
  schema: JsonSchema;
  signal?: AbortSignal;
}

export interface InferenceResult {
  text: string;
  /** Exactly what the SDK reported in `result.response.inferenceSource`. */
  source: InferenceSourceTag | undefined;
  usage: TokenUsage;
}

export interface InferenceEngine {
  readonly id: string;
  readonly mode: InferenceModeTag;
  /** True for deterministic replay engines (demo without a model). Surfaced in every trace record. */
  readonly simulated?: boolean;
  generate(req: InferenceRequest): Promise<InferenceResult>;
}

export type OnDeviceAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';

export interface DeviceCapabilityReport {
  /** True only when on-device inference can run right now without a download. */
  ready: boolean;
  availability: OnDeviceAvailability;
  promptApiPresent: boolean;
  secureContext: boolean;
  chromeMajorVersion: number | null;
  isChromeExtension: boolean;
  online: boolean;
  hardware: {
    deviceMemoryGb: number | null;
    logicalCores: number | null;
    storageQuotaGb: number | null;
    webgpu: boolean | null;
  };
  /** Human-readable blockers, empty when ready. */
  reasons: string[];
  /** Concrete next steps (flags, downloads) for the operator. */
  remediation: string[];
  probedAt: string;
  probeLatencyMs: number;
}

export class InferenceUnavailableError extends Error {
  constructor(message: string, readonly capability?: DeviceCapabilityReport) {
    super(message);
    this.name = 'InferenceUnavailableError';
  }
}

/** Raised when the SDK reports a different inferenceSource than the mode guarantees. */
export class InferenceSourceMismatchError extends Error {
  constructor(readonly expected: InferenceSourceTag, readonly actual: InferenceSourceTag | undefined, readonly engineId: string) {
    super(`Engine ${engineId} must run ${expected} but SDK reported ${actual ?? 'no inferenceSource'}`);
    this.name = 'InferenceSourceMismatchError';
  }
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
