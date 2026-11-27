/**
 * Offline airgap simulator.
 *
 * `navigator.onLine` cannot be forced from script, so the airgap is enforced at the
 * transport layer: while engaged, every outbound channel available to page script
 * (fetch, XMLHttpRequest, sendBeacon, WebSocket, EventSource) is replaced by a stub
 * that records the attempt and fails it. The orchestrator engages the guard for the
 * whole run when `forceAirgapOffline` is set, so "zero network requests" is a measured
 * fact (`attempts.length === 0`), not an assumption.
 *
 * Scope: page-script transports only. Chrome's own model download/inference happens
 * in the browser process and is unaffected — which is exactly the on-device path.
 */

export interface AirgapAttempt {
  channel: 'fetch' | 'xhr' | 'beacon' | 'websocket' | 'eventsource';
  url: string;
  at: number;
}

export class AirgapViolationError extends Error {
  constructor(readonly attempt: AirgapAttempt) {
    super(`Airgap engaged: blocked ${attempt.channel} to ${attempt.url}`);
    this.name = 'AirgapViolationError';
  }
}

type Restore = () => void;

const urlOf = (input: unknown): string => {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof input === 'object' && input !== null && 'url' in input) return String((input as { url: unknown }).url);
  return String(input);
};

export class AirgapGuard {
  private depth = 0;
  private restores: Restore[] = [];
  readonly attempts: AirgapAttempt[] = [];

  constructor(private readonly g: typeof globalThis = globalThis) {}

  get engaged(): boolean {
    return this.depth > 0;
  }

  /** Re-entrant: nested engage() calls are reference-counted. */
  engage(): void {
    if (this.depth++ > 0) return;
    const g = this.g as unknown as Record<string, unknown>;
    const record = (channel: AirgapAttempt['channel'], url: string): AirgapViolationError => {
      const attempt = { channel, url, at: Date.now() };
      this.attempts.push(attempt);
      return new AirgapViolationError(attempt);
    };

    if (typeof g.fetch === 'function') {
      const original = g.fetch;
      g.fetch = (input: unknown) => Promise.reject(record('fetch', urlOf(input)));
      this.restores.push(() => (g.fetch = original));
    }
    const XHR = g.XMLHttpRequest as { prototype: { open: (...a: unknown[]) => void; send: (...a: unknown[]) => void } } | undefined;
    if (XHR?.prototype) {
      const { open, send } = XHR.prototype;
      const urls = new WeakMap<object, string>();
      XHR.prototype.open = function (this: object, ...args: unknown[]) {
        urls.set(this, urlOf(args[1]));
        return open.apply(this, args);
      };
      XHR.prototype.send = function (this: object) {
        throw record('xhr', urls.get(this) ?? 'unknown');
      };
      this.restores.push(() => {
        XHR.prototype.open = open;
        XHR.prototype.send = send;
      });
    }
    const nav = g.navigator as { sendBeacon?: (url: string, data?: unknown) => boolean } | undefined;
    if (nav && typeof nav.sendBeacon === 'function') {
      const original = nav.sendBeacon;
      nav.sendBeacon = (url: string) => {
        record('beacon', url);
        return false;
      };
      this.restores.push(() => (nav.sendBeacon = original));
    }
    for (const [key, channel] of [
      ['WebSocket', 'websocket'],
      ['EventSource', 'eventsource'],
    ] as const) {
      if (typeof g[key] === 'function') {
        const original = g[key];
        g[key] = function blocked(url: unknown) {
          throw record(channel, urlOf(url));
        };
        this.restores.push(() => (g[key] = original));
      }
    }
  }

  disengage(): void {
    if (this.depth === 0) return;
    if (--this.depth > 0) return;
    for (const restore of this.restores.reverse()) restore();
    this.restores = [];
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.engage();
    try {
      return await fn();
    } finally {
      this.disengage();
    }
  }
}
