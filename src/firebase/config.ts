/**
 * Firebase bootstrap. Initialisation order matters:
 *   1. initializeApp
 *   2. FIREBASE_APPCHECK_DEBUG_TOKEN global (must exist BEFORE initializeAppCheck)
 *   3. initializeAppCheck — before any service that attaches App Check tokens (AI Logic, Firestore)
 *   4. Auth, Firestore (persistent IndexedDB cache), Remote Config, AI Logic
 *
 * Chrome-extension (MV3) differences, handled here:
 *   • Auth must come from 'firebase/auth/web-extension' (no remote script loading).
 *   • reCAPTCHA Enterprise cannot load in extension pages (MV3 forbids remote code), so the
 *     extension build relies on an App Check debug token or skips App Check.
 */

import { initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import { CustomProvider, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';
import type { Auth } from 'firebase/auth';
import {
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import {
  fetchAndActivate,
  getBoolean,
  getNumber,
  getRemoteConfig,
  getString,
  isSupported as remoteConfigSupported,
  onConfigUpdate,
  activate,
  type RemoteConfig,
} from 'firebase/remote-config';
import type { RuntimeConfig } from '../core/types';
import { RC_DEFAULTS, readRuntimeConfig, sanitizeConfig } from './runtimeConfig';

export interface AetherFirebaseEnv {
  firebase: FirebaseOptions;
  recaptchaEnterpriseSiteKey?: string;
  /** `true` ⇒ SDK generates & logs a debug token; a UUID string ⇒ use that registered token. */
  appCheckDebugToken?: boolean | string;
}

/**
 * Reads each variable with a direct `import.meta.env.X` reference so Vite substitutes only that
 * value. (Passing `import.meta.env` around as an object makes Vite inline *every* VITE_ variable.)
 */
export function readEnv(): AetherFirebaseEnv {
  // A debug token lets its holder bypass App Check, so it exists ONLY in `vite dev`: the DEV branch
  // is constant-folded away in production builds and the token string never reaches dist/.
  const debug = import.meta.env.DEV ? import.meta.env.VITE_APPCHECK_DEBUG_TOKEN?.trim() : undefined;
  return {
    firebase: {
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
      appId: import.meta.env.VITE_FIREBASE_APP_ID,
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    },
    recaptchaEnterpriseSiteKey: import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY || undefined,
    appCheckDebugToken: !debug ? undefined : debug === 'true' ? true : debug,
  };
}

export const isChromeExtension = (): boolean =>
  typeof (globalThis as { chrome?: { runtime?: { id?: string } } }).chrome?.runtime?.id === 'string';

export interface FirebaseServices {
  app: FirebaseApp;
  appCheck: AppCheck | null;
  auth: Auth;
  db: Firestore;
  remoteConfig: RemoteConfig | null;
  ai: AI;
  /** Current sanitised runtime config (Remote Config ⊕ defaults). */
  getConfig(): RuntimeConfig;
  /** Subscribe to live Remote Config changes (real-time listener). */
  onConfigChange(listener: (cfg: RuntimeConfig) => void): () => void;
  warnings: string[];
}

let services: Promise<FirebaseServices> | null = null;

/** Idempotent. Safe to call from any module; the first call wins. */
export function initFirebase(env: AetherFirebaseEnv = readEnv()): Promise<FirebaseServices> {
  services ??= bootstrap(env);
  return services;
}

async function bootstrap(env: AetherFirebaseEnv): Promise<FirebaseServices> {
  const warnings: string[] = [];
  const app = initializeApp(env.firebase);
  const extension = isChromeExtension();

  // ── App Check ──
  if (env.appCheckDebugToken !== undefined) {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean | string }).FIREBASE_APPCHECK_DEBUG_TOKEN = env.appCheckDebugToken;
  }
  let appCheck: AppCheck | null = null;
  if (extension) {
    if (env.appCheckDebugToken !== undefined) {
      // Debug mode never consults the provider; CustomProvider avoids injecting the reCAPTCHA script (MV3 CSP).
      appCheck = initializeAppCheck(app, {
        provider: new CustomProvider({ getToken: () => Promise.reject(new Error('App Check attestation unavailable in extension; use a debug token')) }),
        isTokenAutoRefreshEnabled: true,
      });
    } else if (env.recaptchaEnterpriseSiteKey && env.firebase.projectId) {
      // reCAPTCHA can't run in an MV3 extension page, so attestation happens in a hidden iframe of the
      // hosted bridge page (allowed domain), which answers this pinned extension ID only.
      const { bridgeTokenProvider } = await import('./appCheckBridgeClient');
      const { appCheckBridgeUrl } = await import('../config/extension');
      appCheck = initializeAppCheck(app, {
        provider: new CustomProvider({ getToken: bridgeTokenProvider(appCheckBridgeUrl(env.firebase.projectId)) }),
        isTokenAutoRefreshEnabled: true,
      });
    } else {
      warnings.push('App Check skipped in extension context (no site key). Enforced backends will reject requests.');
    }
  } else if (env.recaptchaEnterpriseSiteKey) {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(env.recaptchaEnterpriseSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } else if (env.appCheckDebugToken !== undefined) {
    // Local development without a reCAPTCHA key: debug mode only (the provider is never consulted).
    appCheck = initializeAppCheck(app, {
      provider: new CustomProvider({ getToken: () => Promise.reject(new Error('No attestation provider configured; debug token only')) }),
      isTokenAutoRefreshEnabled: true,
    });
    warnings.push('App Check running in DEBUG mode (dev only). Register the debug token in the Firebase console.');
  } else {
    warnings.push('App Check not initialised: VITE_RECAPTCHA_ENTERPRISE_SITE_KEY is empty.');
  }

  // ── Auth ──
  const auth: Auth = extension
    ? ((await import('firebase/auth/web-extension')).getAuth(app) as unknown as Auth)
    : (await import('firebase/auth')).getAuth(app);

  // ── Firestore with offline persistence (replaces deprecated enableIndexedDbPersistence) ──
  let db: Firestore;
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      ignoreUndefinedProperties: true,
    });
  } catch (e) {
    warnings.push(`Persistent Firestore cache unavailable (${(e as Error).message}); using memory cache.`);
    db = initializeFirestore(app, { localCache: memoryLocalCache(), ignoreUndefinedProperties: true });
  }

  // ── Remote Config ──
  let remoteConfig: RemoteConfig | null = null;
  let current: RuntimeConfig = sanitizeConfig({});
  const listeners = new Set<(cfg: RuntimeConfig) => void>();
  const publish = (): void => {
    if (!remoteConfig) return;
    const rc = remoteConfig;
    current = readRuntimeConfig({ getNumber: (k) => getNumber(rc, k), getBoolean: (k) => getBoolean(rc, k), getString: (k) => getString(rc, k) });
    for (const l of listeners) l(current);
  };
  if (await remoteConfigSupported().catch(() => false)) {
    remoteConfig = getRemoteConfig(app);
    remoteConfig.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 60_000 : 3_600_000;
    remoteConfig.settings.fetchTimeoutMillis = 5_000;
    remoteConfig.defaultConfig = RC_DEFAULTS;
    publish(); // defaults (or last activated values) immediately — works offline
    fetchAndActivate(remoteConfig)
      .then(publish)
      .catch((e: unknown) => warnings.push(`Remote Config fetch failed; using cached/default values (${(e as Error).message}).`));
    try {
      onConfigUpdate(remoteConfig, {
        next: () => void activate(remoteConfig!).then(publish),
        error: () => {
          /* real-time channel unavailable (offline / extension); periodic fetch still applies */
        },
        complete: () => {},
      });
    } catch {
      /* onConfigUpdate unsupported in this environment */
    }
  } else {
    warnings.push('Remote Config unsupported here (no IndexedDB); using in-app defaults.');
  }

  // ── Firebase AI Logic ── (Gemini Developer API backend; limited-use App Check tokens for replay protection)
  const ai = getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: appCheck !== null });

  return {
    app,
    appCheck,
    auth,
    db,
    remoteConfig,
    ai,
    getConfig: () => current,
    onConfigChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    warnings,
  };
}
