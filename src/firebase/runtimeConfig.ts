/**
 * Remote Config contract (pure — no Firebase import, so it is unit-testable in Node).
 * Every value fetched from the console is clamped to a safe range: a typo in the
 * console must never disable the conservation gate or make the integrator unbounded.
 */

import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig } from '../core/types';

export const RC_KEYS = {
  maxLocalRetries: 'max_local_retries',
  odeStepSize: 'ode_step_size',
  strictConservationMode: 'strict_conservation_mode',
  allowCloudCompilerFallback: 'allow_cloud_compiler_fallback',
  conservationEpsilon: 'conservation_epsilon',
  cloudModel: 'cloud_model_name',
  maxSimulationSteps: 'max_simulation_steps',
  localCompileTimeoutMs: 'local_compile_timeout_ms',
} as const satisfies Record<keyof RuntimeConfig, string>;

/** In-app defaults (`remoteConfig.defaultConfig`), used offline and before first fetch. */
export const RC_DEFAULTS: Record<string, string | number | boolean> = {
  [RC_KEYS.maxLocalRetries]: DEFAULT_RUNTIME_CONFIG.maxLocalRetries,
  [RC_KEYS.odeStepSize]: DEFAULT_RUNTIME_CONFIG.odeStepSize,
  [RC_KEYS.strictConservationMode]: DEFAULT_RUNTIME_CONFIG.strictConservationMode,
  [RC_KEYS.allowCloudCompilerFallback]: DEFAULT_RUNTIME_CONFIG.allowCloudCompilerFallback,
  [RC_KEYS.conservationEpsilon]: DEFAULT_RUNTIME_CONFIG.conservationEpsilon,
  [RC_KEYS.cloudModel]: DEFAULT_RUNTIME_CONFIG.cloudModel,
  [RC_KEYS.maxSimulationSteps]: DEFAULT_RUNTIME_CONFIG.maxSimulationSteps,
  [RC_KEYS.localCompileTimeoutMs]: DEFAULT_RUNTIME_CONFIG.localCompileTimeoutMs,
};

const clamp = (x: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback;

export function sanitizeConfig(raw: Partial<RuntimeConfig>): RuntimeConfig {
  const d = DEFAULT_RUNTIME_CONFIG;
  const model = typeof raw.cloudModel === 'string' && /^[a-z0-9][a-z0-9.\-]{1,63}$/.test(raw.cloudModel) ? raw.cloudModel : d.cloudModel;
  return {
    maxLocalRetries: Math.round(clamp(raw.maxLocalRetries ?? d.maxLocalRetries, 0, 5, d.maxLocalRetries)),
    odeStepSize: clamp(raw.odeStepSize ?? d.odeStepSize, 1e-6, 10, d.odeStepSize),
    strictConservationMode: typeof raw.strictConservationMode === 'boolean' ? raw.strictConservationMode : d.strictConservationMode,
    allowCloudCompilerFallback: typeof raw.allowCloudCompilerFallback === 'boolean' ? raw.allowCloudCompilerFallback : d.allowCloudCompilerFallback,
    // Upper bound 1e-6: the gate can be tightened remotely but never loosened into meaninglessness.
    conservationEpsilon: clamp(raw.conservationEpsilon ?? d.conservationEpsilon, 1e-15, 1e-6, d.conservationEpsilon),
    cloudModel: model,
    maxSimulationSteps: Math.round(clamp(raw.maxSimulationSteps ?? d.maxSimulationSteps, 1_000, 2_000_000, d.maxSimulationSteps)),
    localCompileTimeoutMs: Math.round(clamp(raw.localCompileTimeoutMs ?? d.localCompileTimeoutMs, 10_000, 600_000, d.localCompileTimeoutMs)),
  };
}

/** Minimal reader interface satisfied by firebase/remote-config's getNumber/getBoolean/getString. */
export interface ConfigReader {
  getNumber(key: string): number;
  getBoolean(key: string): boolean;
  getString(key: string): string;
}

export function readRuntimeConfig(r: ConfigReader): RuntimeConfig {
  return sanitizeConfig({
    maxLocalRetries: r.getNumber(RC_KEYS.maxLocalRetries),
    odeStepSize: r.getNumber(RC_KEYS.odeStepSize),
    strictConservationMode: r.getBoolean(RC_KEYS.strictConservationMode),
    allowCloudCompilerFallback: r.getBoolean(RC_KEYS.allowCloudCompilerFallback),
    conservationEpsilon: r.getNumber(RC_KEYS.conservationEpsilon),
    cloudModel: r.getString(RC_KEYS.cloudModel),
    maxSimulationSteps: r.getNumber(RC_KEYS.maxSimulationSteps),
    localCompileTimeoutMs: r.getNumber(RC_KEYS.localCompileTimeoutMs),
  });
}
