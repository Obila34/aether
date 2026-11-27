/**
 * Direct Chrome Prompt API engine (`LanguageModel`), used when no Firebase project is configured.
 * Same contract as the Firebase ONLY_ON_DEVICE engine: system prompt via initialPrompts,
 * structured output via `responseConstraint`, real on-device execution, zero network.
 */

import { estimateTokens, InferenceUnavailableError, type InferenceEngine, type InferenceRequest, type InferenceResult } from '../core/ports';
import { ON_DEVICE_CREATE_OPTIONS } from '../firebase/capabilities';

interface LanguageModelSession {
  prompt(input: string, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface LanguageModelStatic {
  availability(options?: unknown): Promise<string>;
  create(options?: Record<string, unknown>): Promise<LanguageModelSession>;
}

const lm = (): LanguageModelStatic | undefined => (globalThis as { LanguageModel?: LanguageModelStatic }).LanguageModel;

export const hasPromptApi = (): boolean => typeof lm()?.create === 'function';

export function createPromptApiEngine(): InferenceEngine {
  return {
    id: 'chrome.prompt_api',
    mode: 'only_on_device',
    async generate(req: InferenceRequest): Promise<InferenceResult> {
      const api = lm();
      if (!api) throw new InferenceUnavailableError('Chrome LanguageModel (Prompt API) is not available in this context.');
      const session = await api.create({
        ...ON_DEVICE_CREATE_OPTIONS,
        initialPrompts: [{ role: 'system', content: req.system }],
        ...(req.signal ? { signal: req.signal } : {}),
      });
      try {
        const text = await session.prompt(req.prompt, { responseConstraint: req.schema, ...(req.signal ? { signal: req.signal } : {}) });
        const promptTokens = estimateTokens(req.system) + estimateTokens(req.prompt);
        const outputTokens = estimateTokens(text);
        return { text, source: 'on_device', usage: { promptTokens, outputTokens, totalTokens: promptTokens + outputTokens, estimated: true } };
      } finally {
        session.destroy();
      }
    },
  };
}

export interface NanoBenchmark {
  /** Session creation (model load) time. */
  createMs: number;
  /** Generation time for the fixed benchmark prompt. */
  generateMs: number;
  outputChars: number;
  /** chars/3 ≈ tokens; good enough to compare machines and size timeouts. */
  estTokensPerSec: number;
}

/** Measure local generation speed with a fixed, deterministic prompt (~60 short tokens). */
export async function benchmarkPromptApi(timeoutMs = 90_000): Promise<NanoBenchmark> {
  const api = lm();
  if (!api) throw new InferenceUnavailableError('Chrome LanguageModel (Prompt API) is not available in this context.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const t0 = performance.now();
    const session = await api.create({ ...ON_DEVICE_CREATE_OPTIONS, signal: ctrl.signal });
    const t1 = performance.now();
    try {
      const text = await session.prompt('Write the integers from 1 to 40 separated by single spaces. Output only the numbers.', { signal: ctrl.signal });
      const t2 = performance.now();
      const genS = Math.max(0.001, (t2 - t1) / 1000);
      return { createMs: Math.round(t1 - t0), generateMs: Math.round(t2 - t1), outputChars: text.length, estTokensPerSec: Math.round((text.length / 3 / genS) * 10) / 10 };
    } finally {
      session.destroy();
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Trigger / await the on-device model download. Must run inside a user gesture. */
export async function preparePromptApiModel(onProgress?: (fraction: number) => void): Promise<void> {
  const api = lm();
  if (!api) throw new InferenceUnavailableError('Chrome LanguageModel (Prompt API) is not available in this context.');
  const session = await api.create({
    ...ON_DEVICE_CREATE_OPTIONS,
    monitor: (m: { addEventListener: (t: 'downloadprogress', cb: (e: { loaded: number }) => void) => void }) =>
      m.addEventListener('downloadprogress', (e) => onProgress?.(e.loaded)),
  });
  session.destroy();
}
