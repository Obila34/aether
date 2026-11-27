/**
 * Composition root used by the UI. Picks the best available backend and wires it to the
 * deterministic orchestrator and the telemetry store:
 *
 *   firebase    Firebase AI Logic: ONLY_ON_DEVICE compiler + ONLY_IN_CLOUD Gemini synthesis,
 *               App Check, Remote Config, Auth, Firestore.         (needs VITE_FIREBASE_* config)
 *   prompt-api  Chrome LanguageModel directly; no cloud stage.      (no Firebase config)
 *   simulated   Deterministic replay compiler; no cloud stage.      (no model, no config)
 *
 * Independently of the backend, the judge can switch the Stage-1 compiler to the replay engine
 * (`setSimulation(true)`) — e.g. on hardware without Gemini Nano — while Stage 2 stays the real
 * solver and Stage 3 stays real Gemini. Every simulated record is labelled as such.
 */

import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { AirgapGuard } from '../core/airgap';
import { HybridOrchestrator, type RunRequest, type RunResult } from '../core/hybridOrchestrator';
import type { InferenceEngine } from '../core/ports';
import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig } from '../core/types';
import { benchmarkPromptApi, createPromptApiEngine, hasPromptApi, preparePromptApiModel, type NanoBenchmark } from '../adapters/chromePromptApi';
import { createReplayEngine } from '../adapters/replayEngine';
import { ensureSignedIn } from './auth';
import { createFirebaseEngines, type FirebaseEngineSet } from './aiEngines';
import { probeDeviceCapabilities } from './capabilities';
import { initFirebase, readEnv, type AetherFirebaseEnv, type FirebaseServices } from './config';
import { saveVerifiedRun } from './persistence';
import { bindConnectivity, telemetryStore } from './telemetry';

export type Backend = 'firebase' | 'prompt-api' | 'simulated';

export interface SavedRunSummary {
  runId: string;
  savedAt: string;
  status: RunResult['status'];
  title: string;
  domain: RunResult['domain'];
  compileAttempts: number;
  totalLatencyMs: number;
  airgapped: boolean;
  simulated: boolean;
  destination: 'firestore' | 'firestore_queued' | 'local';
  path: string;
  /** Why a configured Firestore save fell back to local storage. */
  error?: string;
}

export interface AetherRuntime {
  backend: Backend;
  services: FirebaseServices | null;
  orchestrator: HybridOrchestrator;
  airgap: AirgapGuard;
  warnings: string[];
  readonly simulation: boolean;
  readonly cloudAvailable: boolean;
  setSimulation(on: boolean): void;
  run(req: Omit<RunRequest, 'forceAirgapOffline'>): Promise<RunResult>;
  /** Judge control: toggles the transport-level airgap AND (if present) Firestore's network. */
  setAirgap(on: boolean): Promise<void>;
  /** Must be called from a user gesture (Chrome requirement for model download). */
  prepareLocalModel(onProgress?: (fraction: number) => void): Promise<void>;
  /** Measure on-device generation speed (Chrome Prompt API, fixed prompt). */
  benchmarkLocalModel(): Promise<NanoBenchmark>;
  save(result: RunResult): Promise<SavedRunSummary>;
  listSaved(): SavedRunSummary[];
  dispose(): void;
}

const HISTORY_KEY = 'aether.history.v1';

function readHistory(): SavedRunSummary[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? (JSON.parse(raw) as SavedRunSummary[]) : [];
  } catch {
    return [];
  }
}
function writeHistory(items: SavedRunSummary[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    /* storage unavailable (private mode / quota) — history is a convenience only */
  }
}

export const hasFirebaseConfig = (env: AetherFirebaseEnv): boolean =>
  Boolean(env.firebase.apiKey && env.firebase.projectId && env.firebase.appId);

export async function createAetherRuntime(env: AetherFirebaseEnv = readEnv()): Promise<AetherRuntime> {
  const store = telemetryStore;
  const warnings: string[] = [];
  const airgap = new AirgapGuard();
  const unbindConnectivity = typeof window !== 'undefined' ? bindConnectivity(store) : () => {};

  let services: FirebaseServices | null = null;
  if (hasFirebaseConfig(env)) {
    try {
      services = await initFirebase(env);
      warnings.push(...services.warnings);
    } catch (e) {
      warnings.push(`Firebase initialisation failed (${(e as Error).message}); continuing without cloud.`);
    }
  } else {
    warnings.push('No Firebase config (VITE_FIREBASE_*): cloud synthesis, Remote Config and Firestore are disabled.');
  }

  const getConfig = (): RuntimeConfig => services?.getConfig() ?? { ...DEFAULT_RUNTIME_CONFIG };
  store.getState().setConfig(getConfig());
  const unbindConfig = services?.onConfigChange((cfg) => store.getState().setConfig(cfg)) ?? (() => {});

  // Firebase engines are rebuilt if the cloud model id changes remotely.
  let fbEngines: FirebaseEngineSet | null = null;
  let fbModel = '';
  const firebaseEngines = (): FirebaseEngineSet | null => {
    if (!services) return null;
    const m = getConfig().cloudModel;
    if (!fbEngines || m !== fbModel) {
      fbEngines = createFirebaseEngines(services.ai, { cloudModel: m });
      fbModel = m;
    }
    return fbEngines;
  };
  const promptApi = createPromptApiEngine();
  const replay = createReplayEngine();

  const initialCaps = await probeDeviceCapabilities();
  store.getState().setCapability(initialCaps);
  const backend: Backend = services ? 'firebase' : hasPromptApi() ? 'prompt-api' : 'simulated';
  // Default to the replay compiler only when this device cannot run a real local model now or after a
  // download ('unsupported' / 'unavailable'). A 'downloadable' model keeps the real path so the judge can
  // prepare it. The toggle in the HUD overrides either way.
  let simulation = backend === 'simulated' || initialCaps.availability === 'unsupported' || initialCaps.availability === 'unavailable';
  if (simulation) warnings.push('Stage-1 compiler is the deterministic replay engine (no on-device model on this device).');

  const localCompiler = (): InferenceEngine => (simulation ? replay : (firebaseEngines()?.localCompiler ?? promptApi));

  const orchestrator = new HybridOrchestrator({
    get localCompiler() {
      return localCompiler();
    },
    get fallbackCompiler() {
      return firebaseEngines()?.fallbackCompiler;
    },
    get cloudSynthesizer() {
      return firebaseEngines()?.cloudSynthesizer;
    },
    probeCapabilities: async () => {
      const caps = await probeDeviceCapabilities();
      store.getState().setCapability(caps);
      return caps;
    },
    getConfig,
    isOnline: () => store.getState().online,
    airgap,
    onEvent: (e) => store.getState().ingest(e),
  });

  if (services) {
    void ensureSignedIn(services.auth).catch(() => {
      /* offline first launch: retried on save */
    });
  }

  return {
    backend,
    services,
    orchestrator,
    airgap,
    warnings,
    get simulation() {
      return simulation;
    },
    get cloudAvailable() {
      return services !== null;
    },
    setSimulation(on) {
      simulation = on;
    },
    run: (req) => orchestrator.run({ ...req, forceAirgapOffline: store.getState().airgap }),
    async setAirgap(on) {
      store.getState().setAirgap(on);
      if (services) await (on ? disableNetwork(services.db) : enableNetwork(services.db));
    },
    prepareLocalModel: (onProgress) => (services ? firebaseEngines()!.initializeLocalModel(onProgress) : preparePromptApiModel(onProgress)),
    benchmarkLocalModel: () => benchmarkPromptApi(),
    async save(result) {
      const s = store.getState();
      const base = {
        runId: result.runId,
        savedAt: new Date().toISOString(),
        status: result.status,
        title: result.network?.title ?? '(untitled)',
        domain: result.domain,
        compileAttempts: result.compileAttempts,
        totalLatencyMs: Math.round(result.totalLatencyMs),
        airgapped: result.airgap.engaged,
        simulated: result.trace.some((t) => t.simulated),
      };
      let summary: SavedRunSummary = { ...base, destination: 'local', path: `localStorage/${HISTORY_KEY}` };
      if (services) {
        try {
          const user = await ensureSignedIn(services.auth);
          const out = await saveVerifiedRun(services.db, user.uid, result, s.online && !s.airgap);
          summary = { ...base, destination: out.status === 'committed' ? 'firestore' : 'firestore_queued', path: out.path };
        } catch (e) {
          const msg = (e as Error).message;
          warnings.push(`Firestore save failed (${msg}); kept locally.`);
          console.warn('[aether] Firestore save failed', e);
          summary = { ...summary, error: msg };
        }
      }
      writeHistory([summary, ...readHistory().filter((h) => h.runId !== summary.runId)]);
      return summary;
    },
    listSaved: readHistory,
    dispose() {
      unbindConnectivity();
      unbindConfig();
    },
  };
}
