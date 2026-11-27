# Aether — Phase 0: Engineering Architecture & Logic Verification

Status: **core engine + Firebase layer implemented; 128/128 tests passing; `tsc --noEmit` clean. No UI yet.**
Date: 2026-11-27 · Toolchain: Node 24.12, TypeScript 5.9.3, Vite 7.3.8, Vitest 4.1.12, firebase **13.4.0** (latest on npm, published 2026-11-16), zustand 5.1.0.

---

## 1. API & SDK grounding

Two sources were used for every claim. The primary one is the installed SDK itself (`node_modules/@firebase/ai/dist/ai-public.d.ts` and the ESM source), which is authoritative for exact signatures. The other is the current docs pages: firebase.google.com/docs/ai-logic/hybrid-on-device-inference, …/hybrid/web/configuration-options, …/hybrid/web/generate-structured-output, …/ai-logic/models, developer.chrome.com/docs/ai/prompt-api (updated 2026-10-21), and developer.chrome.com/docs/ai/get-started.

### 1.1 `firebase/ai` hybrid inference (verified in SDK 13.4.0 typings + source)

```ts
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, InferenceSource, Schema } from 'firebase/ai';

getAI(app?, { backend?: Backend, useLimitedUseAppCheckTokens?: boolean }): AI
getGenerativeModel(ai, modelParams: ModelParams | HybridParams, requestOptions?): GenerativeModel

interface HybridParams { mode: InferenceMode; onDeviceParams?: OnDeviceParams; inCloudParams?: ModelParams }
interface OnDeviceParams { createOptions?: LanguageModelCreateOptions; promptOptions?: LanguageModelPromptOptions }
interface LanguageModelPromptOptions { responseConstraint?: object }   // JSON Schema for on-device structured output
```

| Constant | Runtime value |
|---|---|
| `InferenceMode.PREFER_ON_DEVICE` | `'prefer_on_device'` |
| `InferenceMode.ONLY_ON_DEVICE` | `'only_on_device'` |
| `InferenceMode.ONLY_IN_CLOUD` | `'only_in_cloud'` |
| `InferenceMode.PREFER_IN_CLOUD` | `'prefer_in_cloud'` |
| `InferenceSource.ON_DEVICE` | **`'on_device'`** |
| `InferenceSource.IN_CLOUD` | **`'in_cloud'`** |

> ⚠️ **Correction to the brief:** `result.response.inferenceSource` holds **lowercase** strings. If you compare against `'ON_DEVICE'`, the check is always false. Compare against `InferenceSource.ON_DEVICE` instead. Aether's core types mirror the SDK values. A compile-time assertion in `src/firebase/aiEngines.ts`, plus a runtime test, guards against drift.

**Structured output, exact syntax:**

```ts
// On-device (Chrome Prompt API): JSON Schema in responseConstraint
onDeviceParams: { createOptions: { expectedInputs: [{type:'text',languages:['en']}], expectedOutputs: [{type:'text',languages:['en']}] },
                  promptOptions:  { responseConstraint: jsonSchema } }
// Cloud: responseMimeType + responseSchema (Schema builders or SchemaRequest); responseJsonSchema is an alternative
inCloudParams: { model, systemInstruction, generationConfig: { responseMimeType: 'application/json', responseSchema: Schema.object({...}) } }
```

`Schema.object({ properties, optionalProperties? })`, `Schema.array({ items, minItems?, maxItems? })`, `Schema.string()`, `Schema.enumString({ enum })`, `Schema.number()`, `Schema.integer()`, `Schema.boolean()`, `Schema.anyOf()`.
Aether keeps **one** plain JSON Schema per contract (`src/core/schema.ts`). It passes that schema verbatim as `responseConstraint` and converts it with `toFirebaseSchema()` for `responseSchema`. A test checks the converted wire format, including the `required[]` list derived from `optionalProperties`.

**Runtime behaviour, from reading the SDK source:**
- `ONLY_ON_DEVICE` throws `AIError(API_NOT_ENABLED)` when `LanguageModel.availability()` returns `'unavailable'`. When it returns `'downloadable'` or `'downloading'`, the SDK waits for a download that only `initializeDeviceModel()` starts, and that call **must happen inside a user gesture**.
- The on-device path **ignores `systemInstruction`** because only `request.contents` reaches `session.prompt()`. Aether therefore puts the instructions inside the prompt for on-device calls.
- The on-device path returns **no `usageMetadata`**. Aether reports token counts as chars/4 estimates and sets `estimated: true` on them.
- The SDK creates a new `LanguageModel` session for every call, and on-device inference is single-turn only.
- With hybrid params and no `inCloudParams`, the default cloud model is `gemini-3.5-flash-lite` (`DEFAULT_HYBRID_IN_CLOUD_MODEL` in 13.4.0).
- `inferenceSource` exists since JS SDK 12.5.0. The docs describe the on-device token budget as about 9,216 tokens.
- On-device has no tools (function calling, grounding, code execution), no audio/video/PDF input, only JPEG/PNG images, and no countTokens.

### 1.2 Chrome on-device model prerequisites
- **Global name:** `LanguageModel`. `window.ai` is the legacy name and doesn't appear in the current docs. `availability()` returns `'unavailable' | 'downloadable' | 'downloading' | 'available'`.
- **Browser:** Chrome desktop on Windows 10/11, macOS 13+, Linux, or ChromeOS on Chromebook Plus. Android and iOS are not supported. Firebase hybrid on web needs **Chrome 139+**. Chrome's status table lists the Prompt API on the **web from Chrome 148** and for **extensions from Chrome 138**. The same page still says the web Prompt API "is still being developed".
- **Local dev flag:** `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, then restart Chrome. This is the only flag Firebase documents.
- **Hardware:** at least 22 GB free on the Chrome profile volume (the model is evicted below 10 GB). Either a GPU with more than 4 GB VRAM, or a CPU with 16 GB+ RAM and 4+ cores. The first download needs an unmetered network. The current model state is visible at `chrome://on-device-internals`.
- **"Gemini Nano 4":** I couldn't confirm that name on any official page. Chrome picks the Gemini Nano build and doesn't expose its version to page script, so Aether reports the on-device engine as "Chrome built-in model (Gemini Nano)" and doesn't claim a version.

**`probeDeviceCapabilities()`** (`src/firebase/capabilities.ts`) never throws. It calls `availability()` with the same `createOptions` handed to the SDK, so both report on the same configuration. Every probe has a timeout (default 1.5 s). It never starts a download and never touches the network. It reports Chrome version, secure context, extension context, `deviceMemory`, cores, storage quota and WebGPU presence. The output is `{ ready, availability, reasons[], remediation[] }`, with the exact flag or step needed for each state.

### 1.3 App Check (`firebase/app-check`)
- `self.FIREBASE_APPCHECK_DEBUG_TOKEN = true | '<registered-uuid>'` must be set **before** `initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: true })`. With `true`, the SDK generates a token and logs it to the console; register that token in Console → App Check → Manage debug tokens.
- From the source: in debug mode the SDK still calls `provider.initialize()`, which would inject the reCAPTCHA script. MV3 extensions forbid remote scripts, so the **extension build uses `CustomProvider` together with the debug token**.
- `getAI(app, { useLimitedUseAppCheckTokens: true })` is enabled whenever App Check is active, for replay protection.

### 1.4 Remote Config (`firebase/remote-config`)
- `getRemoteConfig`, `fetchAndActivate`, `getNumber`, `getBoolean`, `getString`, `onConfigUpdate` (real-time), `activate`, `isSupported`.
- Keys: `max_local_retries` (2), `ode_step_size` (0.05), `strict_conservation_mode` (true), `allow_cloud_compiler_fallback` (false), `conservation_epsilon` (1e-9), `cloud_model_name`, `max_simulation_steps` (200000).
- All values are **clamped**. For example, the epsilon can be tightened remotely but never loosened past 1e-6. The config is snapshotted once per run, so a live update can't change how the gate behaves in the middle of a run.

### 1.5 Firestore (`firebase/firestore`)
- **`enableIndexedDbPersistence` is deprecated** (confirmed in the 13.4.0 typings). The replacement is `initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }), ignoreUndefinedProperties: true })`, with `memoryLocalCache()` as the fallback.
- Firestore rejects nested arrays. `serializeRun()` stores matrices as arrays of row maps and trajectories as `{ t[], series{ id: number[] } }`, downsampled to 120 points. Tests check this.
- When offline, the write lands in the IndexedDB cache straight away. `setDoc` only resolves on server commit, so Aether doesn't wait on it while offline. The airgap toggle also calls `disableNetwork(db)` and `enableNetwork(db)`.
- `firestore.rules` lets an owner write only their own runs, and only runs with `isValid == true`.

### 1.6 Auth
- Sign-in starts anonymous (`signInAnonymously`). Google sign-in uses `linkWithPopup`, which keeps the same uid.
- The extension build must import from **`firebase/auth/web-extension`**; this export was verified in the firebase 13.4.0 package exports. Popups aren't available there; the path is `chrome.identity` followed by `signInWithCredential` (planned for the UI phase).

### 1.7 Cloud model choice
The Firebase models page lists `gemini-4-hydrogen` (stable, 2026-11-12) as its featured model, along with the 3.x Flash and Flash-Lite lines. `gemini-2.5-*` models are retired or being re-routed. Aether's default `cloud_model_name` is `gemini-4-hydrogen` and can be changed through Remote Config without a redeploy. **Check that your Firebase project or billing plan can use it.** If it can't, set the key to `gemini-3.8-flash` or `gemini-3.5-flash-lite`.

---

## 2. Architecture

```
src/core/                 pure TypeScript — no DOM, no Firebase, no network
  types.ts                TelemetryPayload, ReactionOrFluxNetwork, ConservationAudit, SimulationTrajectory, RuntimeConfig
  formula.ts / elements.ts formula & equation parser (parentheses, [complexes], hydrates, ^charges, fractional counts)
  linalg.ts               RREF, rank, null/left-null space, eigenvalues (ELMHES + Francis double-shift HQR)
  system.ts               lowers either network family to dx/dt = S'·v(x); finite-difference Jacobian
  ode.ts                  RK4 with step-doubling error control + NaN/∞/negativity/divergence/step-budget detection
  solver.ts               the deterministic gate: audit → simulate → verifyNetwork()
  schema.ts               JSON-Schema contracts, runtime validator, model-output normalisers
  prompts.ts              compile / repair / synthesis prompts; buildVerifiedGraph() (the only cloud payload)
  ports.ts                InferenceEngine port, DeviceCapabilityReport, typed errors
  airgap.ts               transport-level airgap (fetch, XHR, sendBeacon, WebSocket, EventSource)
  hybridOrchestrator.ts   3-stage state machine
src/firebase/             adapters
  config.ts               app → debug token → App Check → Auth → Firestore(persistent) → Remote Config → AI
  runtimeConfig.ts        RC keys, defaults, clamping
  aiEngines.ts            ONLY_ON_DEVICE / PREFER_ON_DEVICE / ONLY_IN_CLOUD engines + toFirebaseSchema
  capabilities.ts         probeDeviceCapabilities()
  telemetry.ts            Zustand vanilla store (inferenceSource, latency, tokens, conservation, online, airgap, audit log)
  persistence.ts          Firestore-safe serialisation + saveVerifiedRun
  auth.ts, runtime.ts     anonymous-first auth; composition root used by the future UI
firestore.rules
```

### 2.1 Deterministic gate (`solver.ts`)
| Check | Method | Residual reported |
|---|---|---|
| Atom & charge balance | Composition matrix E (elements + charge × species) times stoichiometric S. Each non-exchange reaction must have \|E·S\| ≤ ε = 1e-9 | products − reactants, per element |
| Mass balance | Σ νᵢ·Mᵢ using IUPAC standard weights | Da (null if an element has no tabulated weight) |
| Flux budget | per pool: observed − (Σin − Σout); globally: inflow − outflow − Σaccumulation | per pool, and global |
| Thermodynamics | Wegscheider condition: every null-space cycle of the reversible mass-action subnetwork must have Σ c·ln(kf/kr) = 0 | log residual |
| Structure | ids, references, parameter domains, horizon, formula/charge agreement | per field |
| Dynamics | RK4 must stay finite and non-negative and must not diverge or exhaust its step budget | variable, time |
| Integrity | conserved moieties (left null space of S′) checked along the trajectory | relative drift |
| Stability | Jacobian eigenvalues at t_end. Re λ > 0 means unstable. Zero modes from conserved moieties are expected | max Re λ, stiffness ratio |

Only reactions explicitly marked as exchange can break balance. In strict mode, warnings (unstable eigenvalue, moiety drift) block the gate as errors.

### 2.2 State machine (`hybridOrchestrator.ts`)
```
IDLE → LOCAL_COMPILE → DETERMINISTIC_GATE ─┬→ CLOUD_SYNTHESIS → COMPLETE   (SYNTHESIZED | SYNTHESIS_FAILED)
                              ▲             ├→ COMPLETE                     (VERIFIED_LOCAL)
                              └─ LOCAL_REPAIR ← (≤ max_local_retries)
                                            └→ BLOCKED                      (conservation still fails)
any non-terminal → FAILED
```
Invariants. Each is enforced by the transition table and checked again at the call site:
- **I1.** The only way into `CLOUD_SYNTHESIS` is from `DETERMINISTIC_GATE`, and only with `isValid === true`.
- **I2.** No engine that can reach the cloud runs while the airgap is on. That includes the `PREFER_ON_DEVICE` fallback, even when Remote Config allows it.
- **I3.** If an `ONLY_ON_DEVICE` engine reports `inferenceSource !== 'on_device'`, the run ends with `INFERENCE_SOURCE_MISMATCH`.
- **I4.** The cloud receives only `buildVerifiedGraph()`: species, reactions, parameters and RK4 steady-state metrics. Raw input text, the model's `assumptions` prose and failed attempts are never sent.

The self-correction loop sends the model the exact residual lines, for example `[ELEMENT_IMBALANCE] HK element=H residual=-1`, together with the previous JSON.

The airgap works at the transport layer because page script can't force `navigator.onLine`. Every outbound channel is replaced by a stub that records the attempt and rejects it. "Zero network requests" is therefore measured as `airgap.blockedAttempts.length === 0`, not assumed. Chrome's own on-device inference runs in the browser process and isn't affected.

---

## 3. Test results (`npm test`): 128 passed, 0 failed

Full list: `docs/test-report.txt`. Highlights:

**Stoichiometry and linear algebra**
- Glucose oxidation balances. Leaving out the coefficients gives exactly C −5, H −10, O −5 and a mass residual of −150.13 Da.
- ATP hydrolysis written without its H⁺ is caught as H −1 and charge −1.
- The hexokinase network produces the exact 9×5 S matrix and the expected moieties {ATP+ADP} and {2-DG}.
- A perpetual-motion triangle is rejected with residual ln 6.
- Eigenvalues match analytic results: rotation ±i, companion-matrix roots 1–4, a complex pair under similarity transform, and the trace invariant on a random 6×6.

**RK4 integrator**
- Measured convergence order is 4.0 ± 0.1.
- It matches exp(−t) to 1e-7, conserves harmonic-oscillator energy to 1e-6, and gives bit-identical output across runs.
- It flags negative concentrations, NaN, y′ = y² blow-up, and stiff step-budget exhaustion.
- Michaelis–Menten output matches the integrated rate law. A⇌B settles at K = 2 with λ = −1.5. Autocatalysis gives λ = +0.5, a warning in lax mode and a blocking error in strict mode.

**Realistic failure caught: the "hypoxic ATP crash"**
- The ATP-regeneration Vmax was set below hexokinase demand. Every element balances, but because the hexokinase rate law ignores ATP, ATP is driven negative at t ≈ 9.6 min.
- The gate blocked it dynamically. This came up during development from a fixture I had written wrong, and is now a regression test.

**Hybrid pipeline**
1. Valid input compiles on-device (`on_device`), passes the gate, and produces deterministic RK4 curves. It stays local unless synthesis is requested. When synthesis runs, the cloud prompt doesn't contain the raw hypothesis marker `SECRET-LAB-NOTE-7731`.
2. With a hallucinated dropped proton, the gate catches it and one on-device repair fixes it using the exact residuals; after that the cloud is unlocked. If the network is still broken after 2 retries, the run is `BLOCKED`, with 0 cloud calls and 0 fetches.
3. With `forceAirgapOffline`, stages 1 and 2 plus self-correction complete with `fetch` never called and `blockedAttempts: []`. A deliberately leaky engine's fetch is caught and recorded. Cloud fallback stays off under airgap even when Remote Config allows it.

**Firebase layer**
- The SDK constants equal the lowercase values above.
- Each engine passes the right parameters to `getGenerativeModel`:
  - local: `ONLY_ON_DEVICE` with `responseConstraint`;
  - cloud: `ONLY_IN_CLOUD` with `responseMimeType`, `responseSchema` and `systemInstruction`;
  - fallback: `PREFER_ON_DEVICE` with both branches.
- The probe never throws (rejecting, hanging, nonsense and synchronously throwing `availability()` all handled).
- Remote Config values are clamped.
- The Firestore documents have no nested arrays and stay under 1 MB, and unverified runs are refused.
- The telemetry store tracks source, latency and tokens across a full hybrid run.

---

## 4. Not verified here
- **No real Gemini Nano or Gemini Cloud calls ran.** There's no Firebase project config, and Node has no `LanguageModel`. SDK integration is verified at the call boundary: the exact parameters passed to `getGenerativeModel`, plus the SDK's own constants and source. A live smoke test belongs in Chrome during the UI phase, using a real project and an App Check debug token.
- `vite build` isn't wired up yet because there's no HTML entry until the UI phase. `tsc --noEmit` covers the whole tree.
- The Chrome-extension manifest and the `chrome.identity` Google sign-in are planned for the packaging phase.
