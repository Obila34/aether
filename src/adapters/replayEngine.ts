/**
 * Deterministic replay engine — for judges/devices without Chrome's on-device model.
 * It replays scripted compile/repair outputs, runs in-page with zero network, and is flagged
 * `simulated: true` so every trace record and the HUD label it SIMULATED. Stage 2 (the
 * deterministic gate) and Stage 3 (real Gemini, when Firebase is configured) are unaffected.
 */

import { estimateTokens, type InferenceEngine, type InferenceRequest, type InferenceResult } from '../core/ports';
import { FLUX_COMPILE_SCHEMA } from '../core/schema';
import { SCENARIOS, type Scenario } from '../scenarios';

export interface ReplayOptions {
  /** Simulated per-call latency (ms). Deterministic. */
  latencyMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

function pickScenario(req: InferenceRequest): Scenario {
  const hay = req.prompt;
  const byPrompt = SCENARIOS.find((s) => hay.includes(s.prompt.slice(0, 60)));
  if (byPrompt) return byPrompt;
  const byTitle = SCENARIOS.find((s) => hay.includes(JSON.stringify((s.replay.compile as { title: string }).title)));
  if (byTitle) return byTitle;
  const flux = JSON.stringify(req.schema) === JSON.stringify(FLUX_COMPILE_SCHEMA);
  return SCENARIOS.find((s) => s.id === (flux ? 'carbon' : 'glycolysis'))!;
}

export function createReplayEngine(opts: ReplayOptions = {}): InferenceEngine {
  const repairsServed = new Map<string, number>();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    id: 'replay.simulated',
    mode: 'only_on_device',
    simulated: true,
    async generate(req: InferenceRequest): Promise<InferenceResult> {
      const s = pickScenario(req);
      let out: unknown;
      if (req.task === 'repair') {
        const n = repairsServed.get(s.id) ?? 0;
        repairsServed.set(s.id, n + 1);
        out = s.replay.repairs[Math.min(n, s.replay.repairs.length - 1)] ?? s.replay.compile;
      } else {
        repairsServed.set(s.id, 0);
        out = s.replay.compile;
      }
      await sleep(opts.latencyMs ?? 140);
      const text = JSON.stringify(out);
      const promptTokens = estimateTokens(req.system) + estimateTokens(req.prompt);
      const outputTokens = estimateTokens(text);
      return { text, source: 'on_device', usage: { promptTokens, outputTokens, totalTokens: promptTokens + outputTokens, estimated: true } };
    },
  };
}
