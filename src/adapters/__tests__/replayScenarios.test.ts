import { describe, expect, it } from 'vitest';
import { AirgapGuard } from '../../core/airgap';
import { HybridOrchestrator } from '../../core/hybridOrchestrator';
import { DEFAULT_RUNTIME_CONFIG } from '../../core/types';
import { caps } from '../../core/__tests__/fixtures';
import { SCENARIOS } from '../../scenarios';
import { createReplayEngine } from '../replayEngine';

const orch = (airgap = new AirgapGuard()) =>
  new HybridOrchestrator({
    localCompiler: createReplayEngine({ sleep: async () => {} }),
    // A device with no on-device model at all: the simulated compiler must still be selectable.
    probeCapabilities: async () => caps({ ready: false, availability: 'unsupported', promptApiPresent: false }),
    getConfig: () => DEFAULT_RUNTIME_CONFIG,
    isOnline: () => true,
    airgap,
  });

const expected: Record<string, { status: string; attempts: number; firstCode?: string }> = {
  glycolysis: { status: 'VERIFIED_LOCAL', attempts: 2, firstCode: 'ELEMENT_IMBALANCE' },
  carbon: { status: 'VERIFIED_LOCAL', attempts: 1 },
  'atp-crash': { status: 'BLOCKED', attempts: 3, firstCode: 'NEGATIVE_CONCENTRATION' },
  cycle: { status: 'VERIFIED_LOCAL', attempts: 2, firstCode: 'THERMODYNAMIC_CYCLE' },
};

describe('story/workbench scenarios through the replay compiler', () => {
  for (const sc of SCENARIOS) {
    it(`${sc.id}: ${sc.expectation}`, async () => {
      const r = await orch().run({ payload: { kind: sc.kind, domain: sc.domain, text: sc.prompt }, synthesis: sc.synthesis });
      const exp = expected[sc.id]!;
      expect(r.status).toBe(exp.status);
      expect(r.compileAttempts).toBe(exp.attempts);
      expect(r.trace.filter((t) => t.engineId).every((t) => t.simulated === true && t.inferenceSource === 'on_device')).toBe(true);
      if (exp.firstCode) expect(r.trace.find((t) => t.stage === 'DETERMINISTIC_GATE')!.violations![0]!.code).toBe(exp.firstCode);
      expect(r.cloud.calls).toBe(0);
    });
  }

  it('runs every scenario under airgap with zero network attempts', async () => {
    const guard = new AirgapGuard();
    for (const sc of SCENARIOS) {
      const r = await orch(guard).run({ payload: { kind: sc.kind, domain: sc.domain, text: sc.prompt }, forceAirgapOffline: true });
      expect(r.airgap).toEqual({ engaged: true, blockedAttempts: [] });
    }
    expect(guard.attempts).toEqual([]);
  });
});
