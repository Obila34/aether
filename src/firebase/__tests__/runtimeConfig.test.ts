import { describe, expect, it } from 'vitest';
import { DEFAULT_RUNTIME_CONFIG } from '../../core/types';
import { RC_DEFAULTS, RC_KEYS, readRuntimeConfig, sanitizeConfig } from '../runtimeConfig';

describe('Remote Config contract', () => {
  it('defaults cover every key with the documented values', () => {
    expect(RC_DEFAULTS).toEqual({
      max_local_retries: 2,
      ode_step_size: 0.05,
      strict_conservation_mode: true,
      allow_cloud_compiler_fallback: false,
      conservation_epsilon: 1e-9,
      cloud_model_name: DEFAULT_RUNTIME_CONFIG.cloudModel,
      max_simulation_steps: 200_000,
      local_compile_timeout_ms: 180_000,
    });
    expect(Object.keys(RC_DEFAULTS).sort()).toEqual(Object.values(RC_KEYS).sort());
  });

  it('clamps hostile or mistyped console values', () => {
    const c = sanitizeConfig({
      maxLocalRetries: 99,
      odeStepSize: -1,
      conservationEpsilon: 0.5, // would make the gate meaningless
      cloudModel: 'DROP TABLE; gemini',
      maxSimulationSteps: Number.NaN,
    });
    expect(c.maxLocalRetries).toBe(5);
    expect(c.odeStepSize).toBe(1e-6);
    expect(c.conservationEpsilon).toBe(1e-6);
    expect(c.cloudModel).toBe(DEFAULT_RUNTIME_CONFIG.cloudModel);
    expect(c.maxSimulationSteps).toBe(DEFAULT_RUNTIME_CONFIG.maxSimulationSteps);
  });

  it('reads through the getNumber/getBoolean/getString interface', () => {
    const values: Record<string, number | boolean | string> = {
      ...RC_DEFAULTS,
      max_local_retries: 1,
      allow_cloud_compiler_fallback: true,
      cloud_model_name: 'gemini-3.8-flash',
    };
    const c = readRuntimeConfig({
      getNumber: (k) => Number(values[k]),
      getBoolean: (k) => values[k] === true,
      getString: (k) => String(values[k]),
    });
    expect(c).toMatchObject({ maxLocalRetries: 1, allowCloudCompilerFallback: true, cloudModel: 'gemini-3.8-flash', strictConservationMode: true });
  });
});
