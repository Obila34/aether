import { describe, expect, it, vi } from 'vitest';
import { AirgapGuard, AirgapViolationError } from '../airgap';

describe('AirgapGuard', () => {
  it('blocks and records fetch while engaged, then restores it', async () => {
    const realFetch = globalThis.fetch;
    const guard = new AirgapGuard();
    guard.engage();
    await expect(fetch('https://firebasevertexai.googleapis.com/v1beta/x')).rejects.toBeInstanceOf(AirgapViolationError);
    expect(guard.attempts).toEqual([expect.objectContaining({ channel: 'fetch', url: 'https://firebasevertexai.googleapis.com/v1beta/x' })]);
    guard.disengage();
    expect(globalThis.fetch).toBe(realFetch);
  });

  it('is re-entrant', () => {
    const realFetch = globalThis.fetch;
    const guard = new AirgapGuard();
    guard.engage();
    guard.engage();
    guard.disengage();
    expect(guard.engaged).toBe(true);
    expect(globalThis.fetch).not.toBe(realFetch);
    guard.disengage();
    expect(guard.engaged).toBe(false);
    expect(globalThis.fetch).toBe(realFetch);
  });

  it('blocks XHR, sendBeacon, WebSocket and EventSource on a browser-like global', () => {
    class FakeXhr {
      open(_m: string, _u: string) {}
      send() {}
    }
    const beacon = vi.fn(() => true);
    const g = {
      fetch: vi.fn(),
      XMLHttpRequest: FakeXhr,
      navigator: { sendBeacon: beacon },
      WebSocket: vi.fn(),
      EventSource: vi.fn(),
    } as unknown as typeof globalThis;
    const guard = new AirgapGuard(g);
    guard.engage();
    const xhr = new (g as unknown as { XMLHttpRequest: typeof FakeXhr }).XMLHttpRequest();
    xhr.open('POST', 'https://firestore.googleapis.com/channel');
    expect(() => xhr.send()).toThrow(AirgapViolationError);
    expect((g as unknown as { navigator: { sendBeacon: (u: string) => boolean } }).navigator.sendBeacon('https://x/beacon')).toBe(false);
    expect(() => new (g as unknown as { WebSocket: new (u: string) => unknown }).WebSocket('wss://x')).toThrow(AirgapViolationError);
    expect(() => new (g as unknown as { EventSource: new (u: string) => unknown }).EventSource('https://x/sse')).toThrow(AirgapViolationError);
    expect(guard.attempts.map((a) => a.channel)).toEqual(['xhr', 'beacon', 'websocket', 'eventsource']);
    expect(beacon).not.toHaveBeenCalled();
    guard.disengage();
    expect(g.navigator.sendBeacon).toBe(beacon);
  });
});
