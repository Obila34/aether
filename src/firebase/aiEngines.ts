/**
 * Firebase AI Logic (firebase/ai, SDK 13.4.0) implementations of the core InferenceEngine port.
 *
 * Verified against node_modules/@firebase/ai/dist/ai-public.d.ts and the ESM source:
 *   • getGenerativeModel(ai, HybridParams) with HybridParams = { mode, onDeviceParams?, inCloudParams? }.
 *   • InferenceMode = { PREFER_ON_DEVICE:'prefer_on_device', ONLY_ON_DEVICE:'only_on_device',
 *                       ONLY_IN_CLOUD:'only_in_cloud', PREFER_IN_CLOUD:'prefer_in_cloud' }.
 *   • result.response.inferenceSource ∈ InferenceSource = { ON_DEVICE:'on_device', IN_CLOUD:'in_cloud' }.
 *   • On-device structured output: onDeviceParams.promptOptions.responseConstraint (JSON Schema object).
 *     Cloud structured output: inCloudParams.generationConfig.{responseMimeType:'application/json', responseSchema}.
 *   • On-device path ignores systemInstruction and returns no usageMetadata; it creates a fresh
 *     LanguageModel session per call and supports single-turn only.
 *   • ONLY_ON_DEVICE throws AIError(API_NOT_ENABLED) when LanguageModel.availability() is 'unavailable'.
 */

import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  Schema,
  type AI,
  type GenerateContentResult,
  type GenerativeModel,
  type HybridParams,
} from 'firebase/ai';
import type { JsonSchema } from '../core/schema';
import {
  estimateTokens,
  type InferenceEngine,
  type InferenceModeTag,
  type InferenceRequest,
  type InferenceResult,
  type InferenceSourceTag,
  type TokenUsage,
} from '../core/ports';
import { ON_DEVICE_CREATE_OPTIONS } from './capabilities';

// Compile-time proof that the core's string tags are exactly the SDK's runtime values.
const _sourceCheck: Record<keyof typeof InferenceSource, InferenceSourceTag> = InferenceSource;
const _modeCheck: Record<keyof typeof InferenceMode, InferenceModeTag> = InferenceMode;
void _sourceCheck;
void _modeCheck;

/** Convert the core JSON Schema into Firebase `Schema` builders for `responseSchema`. */
export function toFirebaseSchema(s: JsonSchema): Schema {
  const description = s.description ? { description: s.description } : {};
  switch (s.type) {
    case 'object': {
      const properties: Record<string, Schema> = {};
      for (const [k, v] of Object.entries(s.properties)) properties[k] = toFirebaseSchema(v);
      const required = new Set(s.required ?? []);
      const optionalProperties = Object.keys(s.properties).filter((k) => !required.has(k));
      return Schema.object({ ...description, properties, ...(optionalProperties.length ? { optionalProperties } : {}) });
    }
    case 'array':
      return Schema.array({
        ...description,
        items: toFirebaseSchema(s.items),
        ...(s.minItems !== undefined ? { minItems: s.minItems } : {}),
        ...(s.maxItems !== undefined ? { maxItems: s.maxItems } : {}),
      });
    case 'string':
      return s.enum ? Schema.enumString({ ...description, enum: s.enum }) : Schema.string(description);
    case 'number':
      return Schema.number(description);
    case 'integer':
      return Schema.integer(description);
    case 'boolean':
      return Schema.boolean(description);
  }
}

function usageOf(result: GenerateContentResult, req: InferenceRequest, text: string): TokenUsage {
  const u = result.response.usageMetadata;
  if (u) return { promptTokens: u.promptTokenCount, outputTokens: u.candidatesTokenCount, totalTokens: u.totalTokenCount, estimated: false };
  const promptTokens = estimateTokens(req.system) + estimateTokens(req.prompt);
  const outputTokens = estimateTokens(text);
  return { promptTokens, outputTokens, totalTokens: promptTokens + outputTokens, estimated: true };
}

type ModelFactory = (req: InferenceRequest) => GenerativeModel;

/** One GenerativeModel per (task, schema) — responseConstraint is fixed at model construction. */
class FirebaseEngine implements InferenceEngine {
  private readonly cache = new Map<string, GenerativeModel>();
  constructor(
    readonly id: string,
    readonly mode: InferenceModeTag,
    private readonly factory: ModelFactory,
    private readonly inlineSystem: boolean,
  ) {}

  model(req: InferenceRequest): GenerativeModel {
    const key = `${req.task}\u0000${this.inlineSystem ? '' : req.system}\u0000${JSON.stringify(req.schema)}`;
    let m = this.cache.get(key);
    if (!m) {
      m = this.factory(req);
      this.cache.set(key, m);
    }
    return m;
  }

  async generate(req: InferenceRequest): Promise<InferenceResult> {
    const prompt = this.inlineSystem ? `${req.system}\n\n${req.prompt}` : req.prompt;
    const result = await this.model(req).generateContent(prompt, req.signal ? { signal: req.signal } : undefined);
    const text = result.response.text();
    return { text, source: result.response.inferenceSource, usage: usageOf(result, req, text) };
  }
}

export interface FirebaseEngineSet {
  localCompiler: InferenceEngine;
  fallbackCompiler: InferenceEngine;
  cloudSynthesizer: InferenceEngine;
  /**
   * Ask Chrome to download / warm the on-device model. MUST be called from a user gesture
   * (SDK requirement: initializeDeviceModel without user activation errors if a download is needed).
   */
  initializeLocalModel(onProgress?: (fraction: number) => void): Promise<void>;
}

export function createFirebaseEngines(ai: AI, opts: { cloudModel: string; temperature?: number }): FirebaseEngineSet {
  const cloudGen = (schema: JsonSchema) => ({
    responseMimeType: 'application/json',
    responseSchema: toFirebaseSchema(schema),
    temperature: opts.temperature ?? 0.2,
  });

  const onDevice = (schema: JsonSchema): HybridParams['onDeviceParams'] => ({
    createOptions: { ...ON_DEVICE_CREATE_OPTIONS, expectedInputs: [...ON_DEVICE_CREATE_OPTIONS.expectedInputs], expectedOutputs: [...ON_DEVICE_CREATE_OPTIONS.expectedOutputs] },
    promptOptions: { responseConstraint: schema },
  });

  const local = new FirebaseEngine(
    'nano.only_on_device',
    InferenceMode.ONLY_ON_DEVICE,
    (req) => getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE, onDeviceParams: onDevice(req.schema), inCloudParams: { model: opts.cloudModel } }),
    true,
  );

  const fallback = new FirebaseEngine(
    `hybrid.prefer_on_device(${opts.cloudModel})`,
    InferenceMode.PREFER_ON_DEVICE,
    (req) =>
      getGenerativeModel(ai, {
        mode: InferenceMode.PREFER_ON_DEVICE,
        onDeviceParams: onDevice(req.schema),
        inCloudParams: { model: opts.cloudModel, generationConfig: cloudGen(req.schema) },
      }),
    // Inline the instructions so both the on-device and cloud branches of PREFER_ON_DEVICE see them.
    true,
  );

  const cloud = new FirebaseEngine(
    `gemini.only_in_cloud(${opts.cloudModel})`,
    InferenceMode.ONLY_IN_CLOUD,
    (req) =>
      getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: { model: opts.cloudModel, systemInstruction: req.system, generationConfig: cloudGen(req.schema) },
      }),
    false,
  );

  return {
    localCompiler: local,
    fallbackCompiler: fallback,
    cloudSynthesizer: cloud,
    async initializeLocalModel(onProgress) {
      const m = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: { createOptions: { expectedInputs: [...ON_DEVICE_CREATE_OPTIONS.expectedInputs], expectedOutputs: [...ON_DEVICE_CREATE_OPTIONS.expectedOutputs] } },
        inCloudParams: { model: opts.cloudModel },
      });
      await m.initializeDeviceModel(onProgress);
    },
  };
}
