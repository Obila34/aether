import { describe, expect, it } from 'vitest';
import { COMPACT_EXAMPLE, compileSystemPrompt, describeViolations, repairPrompt } from '../prompts';
import { normalizeReactionCompile } from '../schema';
import { auditReactionNetwork, verifyNetwork } from '../solver';

describe('on-device prompts', () => {
  it('the worked example is itself a valid, balanced, simulatable network', () => {
    const n = normalizeReactionCompile(COMPACT_EXAMPLE, 'example');
    if (!n.ok) throw new Error(JSON.stringify(n.violations));
    expect(auditReactionNetwork(n.network).isValid).toBe(true);
    expect(verifyNetwork(n.network).isValid).toBe(true);
  });

  it('tells the model that conditions are not species, and embeds the example', () => {
    const p = compileSystemPrompt('reaction', true);
    expect(p).toContain('NEVER create a species or a reaction for a condition or a process');
    expect(p).toContain('"eq":"pyr + nadh + h -> lac + nad"');
  });

  it('repair messages carry a concrete FIX per violation type', () => {
    const msg = describeViolations([
      { code: 'INVALID_FORMULA', severity: 'error', target: 'hypoxia', message: 'Unknown element "Hy"' },
      { code: 'UNKNOWN_REFERENCE', severity: 'error', target: 'hexokinase_inhibition', message: 'references undeclared species "hk"' },
    ]);
    expect(msg).toContain('[INVALID_FORMULA] hypoxia');
    expect(msg).toContain('FIX: Use a real molecular formula. If this is a condition or process (e.g. hypoxia), not a chemical, DELETE the species.');
    expect(msg).toContain('FIX: Every id used in an equation');
    expect(repairPrompt('{}', [])).toContain('Do NOT return the previous JSON unchanged.');
  });
});
