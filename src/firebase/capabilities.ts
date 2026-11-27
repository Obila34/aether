/**
 * Deterministic, non-throwing probe of Chrome's built-in model (Prompt API, `LanguageModel`).
 *
 * Verified requirements (developer.chrome.com/docs/ai/prompt-api & /get-started, firebase.google.com/docs/ai-logic/hybrid-on-device-inference):
 *   • Chrome desktop on Windows 10/11, macOS 13+, Linux, or ChromeOS (Chromebook Plus). No Android/iOS.
 *   • Firebase AI Logic hybrid on web: Chrome 139+; Prompt API on the open web listed from Chrome 148
 *     (extensions: Chrome 138). For local dev enable chrome://flags/#prompt-api-for-gemini-nano-multimodal-input.
 *   • ≥ 22 GB free on the profile volume; GPU with > 4 GB VRAM, or CPU with ≥ 16 GB RAM and ≥ 4 cores.
 *   • Unmetered network for the one-time model download. Check chrome://on-device-internals.
 *   • Chrome does not expose the Gemini Nano version to page script; "which Nano" is Chrome's choice.
 * The probe never triggers a download (availability() only) and never touches the network.
 */

import type { DeviceCapabilityReport, OnDeviceAvailability } from '../core/ports';

/** Must match the createOptions handed to the SDK so availability() answers for the same configuration. */
export const ON_DEVICE_CREATE_OPTIONS = Object.freeze({
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
});

export const MIN_CHROME_FOR_FIREBASE_HYBRID = 139;

interface LanguageModelLike {
  availability(options?: unknown): Promise<string>;
}

interface ProbeEnv {
  LanguageModel?: LanguageModelLike;
  isSecureContext?: boolean;
  chrome?: { runtime?: { id?: string } };
  navigator?: {
    onLine?: boolean;
    userAgent?: string;
    userAgentData?: { brands?: Array<{ brand: string; version: string }> };
    deviceMemory?: number;
    hardwareConcurrency?: number;
    storage?: { estimate?: () => Promise<{ quota?: number }> };
    gpu?: { requestAdapter?: () => Promise<unknown> };
  };
}

export interface ProbeOptions {
  timeoutMs?: number;
  now?: () => number;
}

const AVAILABILITY_VALUES: ReadonlySet<string> = new Set(['available', 'downloadable', 'downloading', 'unavailable']);

async function withTimeout<T>(p: Promise<T> | undefined, ms: number): Promise<T | undefined> {
  if (!p) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function chromeMajor(nav: ProbeEnv['navigator']): number | null {
  const brands = nav?.userAgentData?.brands ?? [];
  const brand = brands.find((b) => b.brand === 'Google Chrome') ?? brands.find((b) => b.brand === 'Chromium');
  if (brand) {
    const v = Number.parseInt(brand.version, 10);
    if (Number.isFinite(v)) return v;
  }
  const m = /Chrome\/(\d+)/.exec(nav?.userAgent ?? '');
  return m ? Number(m[1]) : null;
}

export async function probeDeviceCapabilities(env: ProbeEnv = globalThis as unknown as ProbeEnv, opts: ProbeOptions = {}): Promise<DeviceCapabilityReport> {
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const timeoutMs = opts.timeoutMs ?? 1500;
  const t0 = now();
  const reasons: string[] = [];
  const remediation: string[] = [];
  const nav = env.navigator;

  const secureContext = env.isSecureContext === true;
  const isChromeExtension = typeof env.chrome?.runtime?.id === 'string';
  const major = chromeMajor(nav);
  const lm = env.LanguageModel;
  const promptApiPresent = typeof lm?.availability === 'function';

  let availability: OnDeviceAvailability = 'unsupported';
  if (promptApiPresent) {
    let raw: string | undefined;
    try {
      raw = await withTimeout(lm!.availability(ON_DEVICE_CREATE_OPTIONS), timeoutMs);
    } catch {
      raw = undefined;
    }
    availability = raw !== undefined && AVAILABILITY_VALUES.has(raw) ? (raw as OnDeviceAvailability) : 'unavailable';
  }

  const [estimate, adapter] = await Promise.all([
    withTimeout(nav?.storage?.estimate?.(), timeoutMs),
    withTimeout(nav?.gpu?.requestAdapter?.(), timeoutMs),
  ]);
  const hardware = {
    deviceMemoryGb: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null,
    logicalCores: typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    storageQuotaGb: typeof estimate?.quota === 'number' ? Math.round((estimate.quota / 1e9) * 10) / 10 : null,
    webgpu: nav?.gpu ? adapter !== undefined && adapter !== null : null,
  };

  if (!secureContext) {
    reasons.push('Not a secure context (Prompt API requires https:// or localhost).');
    remediation.push('Serve over https or http://localhost.');
  }
  if (major === null) {
    reasons.push('Browser is not Chrome/Chromium.');
    remediation.push('Use Chrome desktop (Windows 10/11, macOS 13+, Linux, ChromeOS on Chromebook Plus).');
  } else if (major < MIN_CHROME_FOR_FIREBASE_HYBRID) {
    reasons.push(`Chrome ${major} < ${MIN_CHROME_FOR_FIREBASE_HYBRID} (minimum for Firebase AI Logic hybrid inference).`);
    remediation.push('Update Chrome.');
  }
  switch (availability) {
    case 'unsupported':
      reasons.push('LanguageModel (Prompt API) is not exposed to this page.');
      remediation.push('Enable chrome://flags/#prompt-api-for-gemini-nano-multimodal-input and restart Chrome (local dev), or run as the unpacked extension.');
      break;
    case 'unavailable':
      reasons.push('Chrome reports the on-device model as unavailable for this device/configuration.');
      remediation.push('Check chrome://on-device-internals: needs ≥ 22 GB free disk and a GPU with > 4 GB VRAM, or ≥ 16 GB RAM with ≥ 4 cores.');
      break;
    case 'downloadable':
      reasons.push('On-device model not downloaded yet.');
      remediation.push('Click "Prepare local model" (calls model.initializeDeviceModel() inside a user gesture) on an unmetered connection.');
      break;
    case 'downloading':
      reasons.push('On-device model download in progress.');
      remediation.push('Wait for the download to finish (progress via initializeDeviceModel callback).');
      break;
    case 'available':
      break;
  }

  return {
    ready: availability === 'available' && secureContext,
    availability,
    promptApiPresent,
    secureContext,
    chromeMajorVersion: major,
    isChromeExtension,
    online: nav?.onLine !== false,
    hardware,
    reasons,
    remediation,
    probedAt: new Date().toISOString(),
    probeLatencyMs: Math.round((now() - t0) * 100) / 100,
  };
}
