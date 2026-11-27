import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AI, HybridParams } from 'firebase/ai';
import { REACTION_COMPILE_SCHEMA, SYNTHESIS_SCHEMA } from '../../core/schema';

const captured: HybridParams[] = [];
const responses: Array<{ text: string; inferenceSource?: string; usageMetadata?: unknown }> = [];
const initializeDeviceModel = vi.fn(async () => {});

vi.mock('firebase/ai', async (importOriginal) => {
  const real = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...real,
    getGenerativeModel: vi.fn((_ai: AI, params: HybridParams) => {
      captured.push(params);
      return {
        initializeDeviceModel,
        generateContent: vi.fn(async () => {
          const r = responses.shift()!;
          return { response: { text: () => r.text, inferenceSource: r.inferenceSource, usageMetadata: r.usageMetadata } };
        }),
      };
    }),
  };
});

const { createFirebaseEngines, toFirebaseSchema } = await import('../aiEngines');
const { InferenceMode, InferenceSource } = await import('firebase/ai');

beforeEach(() => {
  captured.length = 0;
  responses.length = 0;
});

describe('SDK constants (firebase 13.4.0)', () => {
  it('match the lowercase runtime values the core relies on', () => {
    expect(InferenceMode).toEqual({
      PREFER_ON_DEVICE: 'prefer_on_device',
      ONLY_ON_DEVICE: 'only_on_device',
      ONLY_IN_CLOUD: 'only_in_cloud',
      PREFER_IN_CLOUD: 'prefer_in_cloud',
    });
    expect(InferenceSource).toEqual({ ON_DEVICE: 'on_device', IN_CLOUD: 'in_cloud' });
  });
});

describe('toFirebaseSchema', () => {
  it('serialises to the Gemini responseSchema wire format with required[] derived from optionalProperties', () => {
    const wire = JSON.parse(JSON.stringify(toFirebaseSchema(REACTION_COMPILE_SCHEMA)));
    expect(wire.type).toBe('object');
    expect(wire.required.sort()).toEqual(['assumptions', 'reactions', 'species', 'tEnd', 'title']);
    expect(wire.properties.reactions).toMatchObject({ type: 'array', minItems: 1, maxItems: 40 });
    expect(wire.properties.reactions.items.properties.rateLaw).toMatchObject({ type: 'string', enum: ['mass_action', 'michaelis_menten', 'constant'] });
    expect(wire.properties.species.items.properties.charge.type).toBe('integer');
  });
});

describe('Firebase AI Logic engines', () => {
  const ai = {} as AI;

  it('local compiler: ONLY_ON_DEVICE + responseConstraint, instructions inlined, usage estimated', async () => {
    const engines = createFirebaseEngines(ai, { cloudModel: 'gemini-4-hydrogen' });
    responses.push({ text: '{"ok":true}', inferenceSource: 'on_device' });
    const r = await engines.localCompiler.generate({ task: 'compile', system: 'RULES', prompt: 'HYPOTHESIS', schema: REACTION_COMPILE_SCHEMA });
    const p = captured[0]!;
    expect(p.mode).toBe('only_on_device');
    expect(p.onDeviceParams?.promptOptions?.responseConstraint).toBe(REACTION_COMPILE_SCHEMA);
    expect(p.onDeviceParams?.createOptions?.expectedInputs).toEqual([{ type: 'text', languages: ['en'] }]);
    expect(r).toEqual({
      text: '{"ok":true}',
      source: 'on_device',
      usage: expect.objectContaining({ estimated: true }),
    });
  });

  it('cloud synthesizer: ONLY_IN_CLOUD + responseMimeType/responseSchema + systemInstruction, real usage', async () => {
    const engines = createFirebaseEngines(ai, { cloudModel: 'gemini-4-hydrogen' });
    responses.push({ text: '{}', inferenceSource: 'in_cloud', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } });
    const r = await engines.cloudSynthesizer.generate({ task: 'synthesize', system: 'SYS', prompt: 'GRAPH', schema: SYNTHESIS_SCHEMA });
    const p = captured[0]!;
    expect(p.mode).toBe('only_in_cloud');
    expect(p.inCloudParams).toMatchObject({ model: 'gemini-4-hydrogen', systemInstruction: 'SYS', generationConfig: { responseMimeType: 'application/json' } });
    expect(p.inCloudParams?.generationConfig?.responseSchema).toBeDefined();
    expect(p.onDeviceParams).toBeUndefined();
    expect(r.usage).toEqual({ promptTokens: 10, outputTokens: 5, totalTokens: 15, estimated: false });
  });

  it('fallback compiler: PREFER_ON_DEVICE configures both branches', async () => {
    const engines = createFirebaseEngines(ai, { cloudModel: 'gemini-3.8-flash' });
    responses.push({ text: '{}', inferenceSource: 'in_cloud' });
    await engines.fallbackCompiler.generate({ task: 'compile', system: 'S', prompt: 'P', schema: REACTION_COMPILE_SCHEMA });
    const p = captured[0]!;
    expect(p.mode).toBe('prefer_on_device');
    expect(p.onDeviceParams?.promptOptions?.responseConstraint).toBe(REACTION_COMPILE_SCHEMA);
    expect(p.inCloudParams?.generationConfig?.responseSchema).toBeDefined();
  });

  it('reuses one GenerativeModel per (task, schema) because responseConstraint is fixed at construction', async () => {
    const engines = createFirebaseEngines(ai, { cloudModel: 'm' });
    responses.push({ text: '{}', inferenceSource: 'on_device' }, { text: '{}', inferenceSource: 'on_device' });
    const req = { task: 'compile' as const, system: 'S', prompt: 'P', schema: REACTION_COMPILE_SCHEMA };
    await engines.localCompiler.generate(req);
    await engines.localCompiler.generate({ ...req, prompt: 'other' });
    expect(captured).toHaveLength(1);
  });

  it('initializeLocalModel forwards download progress', async () => {
    const engines = createFirebaseEngines(ai, { cloudModel: 'm' });
    const cb = () => {};
    await engines.initializeLocalModel(cb);
    expect(initializeDeviceModel).toHaveBeenCalledWith(cb);
    expect(captured[0]!.mode).toBe('only_on_device');
  });
});
