import { describe, expect, it } from 'vitest';
import { EXTENSION_ID, EXTENSION_ORIGIN, appCheckBridgeUrl } from '../../config/extension';
import { isBridgeRequest, tokenExpiryMillis } from '../protocol';
import manifest from '../../../public/manifest.json';
import { createHash } from 'node:crypto';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('App Check bridge protocol', () => {
  it('accepts only well-formed token requests', () => {
    expect(isBridgeRequest({ type: 'aether:appcheck:get', id: 1, forceRefresh: false })).toBe(true);
    expect(isBridgeRequest({ type: 'aether:appcheck:get', id: '1' })).toBe(false);
    expect(isBridgeRequest({ type: 'other', id: 1 })).toBe(false);
    expect(isBridgeRequest(null)).toBe(false);
  });

  it('reads the JWT exp claim, with a safe fallback', () => {
    const now = 1_800_000_000_000;
    const jwt = `${b64url({ alg: 'RS256' })}.${b64url({ exp: now / 1000 + 3600 })}.sig`;
    expect(tokenExpiryMillis(jwt, now)).toBe(now + 3_600_000);
    expect(tokenExpiryMillis('not-a-jwt', now)).toBe(now + 30 * 60 * 1000);
  });

  it('pins the extension ID to the manifest public key (Chrome ID derivation)', () => {
    const der = Buffer.from((manifest as { key: string }).key, 'base64');
    const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
    expect(id).toBe(EXTENSION_ID);
    expect(EXTENSION_ORIGIN).toBe(`chrome-extension://${id}`);
    expect(appCheckBridgeUrl('aether-hybridai-2026')).toBe('https://aether-hybridai-2026.web.app/appcheck-bridge.html');
  });
});
