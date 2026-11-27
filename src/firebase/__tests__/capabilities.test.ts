import { describe, expect, it, vi } from 'vitest';
import { ON_DEVICE_CREATE_OPTIONS, probeDeviceCapabilities } from '../capabilities';

const chromeNav = (version: number, extra: Record<string, unknown> = {}) => ({
  onLine: true,
  userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`,
  userAgentData: { brands: [{ brand: 'Chromium', version: String(version) }, { brand: 'Google Chrome', version: String(version) }] },
  deviceMemory: 8,
  hardwareConcurrency: 12,
  storage: { estimate: async () => ({ quota: 120e9 }) },
  gpu: { requestAdapter: async () => ({}) },
  ...extra,
});

describe('probeDeviceCapabilities', () => {
  it('reports ready when Chrome says the model is available, using the same createOptions as the SDK', async () => {
    const availability = vi.fn(async () => 'available');
    const r = await probeDeviceCapabilities({ LanguageModel: { availability }, isSecureContext: true, navigator: chromeNav(150) });
    expect(availability).toHaveBeenCalledWith(ON_DEVICE_CREATE_OPTIONS);
    expect(r).toMatchObject({
      ready: true,
      availability: 'available',
      promptApiPresent: true,
      chromeMajorVersion: 150,
      hardware: { deviceMemoryGb: 8, logicalCores: 12, storageQuotaGb: 120, webgpu: true },
      reasons: [],
    });
  });

  it('explains a missing Prompt API with the exact chrome://flags remediation', async () => {
    const r = await probeDeviceCapabilities({ isSecureContext: true, navigator: chromeNav(150) });
    expect(r.ready).toBe(false);
    expect(r.availability).toBe('unsupported');
    expect(r.remediation.join(' ')).toContain('chrome://flags/#prompt-api-for-gemini-nano-multimodal-input');
  });

  it('distinguishes downloadable / downloading and points to initializeDeviceModel', async () => {
    const r = await probeDeviceCapabilities({ LanguageModel: { availability: async () => 'downloadable' }, isSecureContext: true, navigator: chromeNav(150) });
    expect(r).toMatchObject({ ready: false, availability: 'downloadable' });
    expect(r.remediation.join(' ')).toContain('initializeDeviceModel');
  });

  it('never throws: rejected, hanging, or nonsense availability() all degrade to "unavailable"', async () => {
    const rejecting = await probeDeviceCapabilities({ LanguageModel: { availability: () => Promise.reject(new Error('boom')) }, isSecureContext: true, navigator: chromeNav(150) });
    expect(rejecting.availability).toBe('unavailable');

    const hanging = await probeDeviceCapabilities(
      { LanguageModel: { availability: () => new Promise<string>(() => {}) }, isSecureContext: true, navigator: chromeNav(150) },
      { timeoutMs: 20 },
    );
    expect(hanging.availability).toBe('unavailable');

    const nonsense = await probeDeviceCapabilities({ LanguageModel: { availability: async () => 'maybe' }, isSecureContext: true, navigator: chromeNav(150) });
    expect(nonsense.availability).toBe('unavailable');

    const throwingSync = await probeDeviceCapabilities({
      LanguageModel: {
        availability: () => {
          throw new Error('sync');
        },
      },
      isSecureContext: true,
      navigator: chromeNav(150),
    });
    expect(throwingSync.availability).toBe('unavailable');
  });

  it('flags old Chrome, non-Chrome browsers and insecure contexts', async () => {
    const old = await probeDeviceCapabilities({ LanguageModel: { availability: async () => 'available' }, isSecureContext: true, navigator: chromeNav(131) });
    expect(old.reasons.join(' ')).toContain('Chrome 131 < 139');

    const firefox = await probeDeviceCapabilities({ isSecureContext: true, navigator: { userAgent: 'Mozilla/5.0 Firefox/140.0' } });
    expect(firefox.chromeMajorVersion).toBeNull();
    expect(firefox.reasons.join(' ')).toContain('not Chrome');

    const insecure = await probeDeviceCapabilities({ LanguageModel: { availability: async () => 'available' }, isSecureContext: false, navigator: chromeNav(150) });
    expect(insecure.ready).toBe(false);
  });

  it('detects the Chrome-extension context', async () => {
    const r = await probeDeviceCapabilities({ chrome: { runtime: { id: 'abcdefghijklmnop' } }, isSecureContext: true, navigator: chromeNav(150) });
    expect(r.isChromeExtension).toBe(true);
  });

  it('works on a bare global (Node) without throwing', async () => {
    await expect(probeDeviceCapabilities()).resolves.toMatchObject({ ready: false });
  });
});
