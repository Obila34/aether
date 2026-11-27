# Aether

**On-device AI proposes. Physics decides. The cloud only sees what is true.**

Aether is a hybrid AI workbench for the **#BuildHybridAI 2026** hackathon, built on **Firebase AI Logic**.
Gemini Nano on your device turns a scientific hypothesis or a raw sensor log into a reaction or
carbon-flux network. A deterministic physics engine then checks it: atoms, charge, mass, flux budgets,
thermodynamics and simulated dynamics. Only a network that passes is sent to Gemini in the cloud.

**Live app:** https://aether-hybridai-2026.web.app

---

## Try it in 2 minutes

1. Open the live app and scroll through the story. Click any **pulsing lime hotspot**, or **LAUNCH WORKBENCH ›**.
2. In the workbench, pick a scenario and click **RUN HYBRID PIPELINE ›**:

   | Scenario | What you'll see |
   |---|---|
   | **Hypoxic glycolysis** | A dropped proton is caught (`H −1`, `charge −1`), repaired locally, then the cloud writes a protocol |
   | **Forest carbon budget** | Tower telemetry closes to Δ = 0 in every pool |
   | **Severe-hypoxia ATP crash** | Every atom balances, but ATP would go negative at minute 9.6, so it's **blocked** before any cloud call |
   | **Isomerase cycle audit** | A perpetual-motion loop (ΠK = 6) is caught and repaired |

3. Watch the **Live Judge HUD**: `inferenceSource` (`ON_DEVICE` / `IN_CLOUD`), latency, tokens and cloud calls.
4. Turn on **OFFLINE AIRGAP** and run again. Stages 1 and 2 still work. Every network attempt is blocked and counted, and the count stays at 0.
5. Open **TELEMETRY GRAPH** (RK4 curves, Jacobian eigenvalues) and **AUDIT LOGS**. The audit log shows the exact payload that left the device, or "Nothing."

### About Gemini Nano on your machine
- If Chrome reports Nano as available, Aether uses it automatically (`ONLY_ON_DEVICE`). Click **TEST NANO SPEED** to see your machine's speed.
- On CPU-only laptops Nano is slow: we measured **≈ 1.6 tokens/s**, so one compile takes about 4 minutes. On a GPU machine it takes seconds.
- No Nano, or too slow? Turn on **REPLAY COMPILER**. Stage 1 then replays a scripted model answer, labelled **SIMULATED** everywhere. Stage 2 and Stage 3 stay real.

**A real Nano result from our CPU-only test machine.** Nano (`ON_DEVICE`, 326 s over 3 calls) modelled "hypoxia" and "hexokinase inhibition" as chemical species. The gate rejected that every time (`INVALID_FORMULA`, `UNKNOWN_REFERENCE`). Cloud synthesis stayed **locked** with 0 cloud calls, so the hallucination never reached Gemini and cost nothing.

---

## How it works

```
 hypothesis / sensor log
          │
  Stage 1 │  Gemini Nano · Firebase AI Logic · InferenceMode.ONLY_ON_DEVICE
          │  responseConstraint (compact JSON schema) · inferenceSource verified === 'on_device'
          ▼
  Stage 2 │  Deterministic gate (pure TypeScript, no network)
          │  E·S = 0 per element & charge · Σ νᵢMᵢ · pool budgets · Wegscheider cycles
          │  adaptive RK4 · negativity / divergence · moiety drift · Jacobian eigenvalues
          │  ✗ → exact residuals + FIX hints back to Nano (≤ max_local_retries) → else BLOCKED
          ▼ ✓
  Stage 3 │  Gemini · InferenceMode.ONLY_IN_CLOUD · responseSchema
          │  receives ONLY the verified graph + RK4 steady state (never the raw text)
          ▼
   mechanistic insights · testable protocols · saved to Firestore
```

**Guarantees** (enforced by a transition table and re-checked at the call site, each covered by tests):
- The cloud is reachable only from the gate, and only when `isValid === true`.
- Nothing that can reach the cloud runs while the airgap is on.
- If an `ONLY_ON_DEVICE` call reports any other `inferenceSource`, the run fails.
- Only the verified graph and its metrics ever leave the device.

### Firebase services in use
| Service | Use |
|---|---|
| **AI Logic** (`firebase/ai`) | Hybrid engines: `ONLY_ON_DEVICE` compiler, `ONLY_IN_CLOUD` synthesis, `PREFER_ON_DEVICE` fallback |
| **App Check** | reCAPTCHA Enterprise, enforced on AI Logic. The extension gets tokens through a hosted bridge page, and debug tokens exist in dev only |
| **Remote Config** | Live tuning: `max_local_retries`, `conservation_epsilon` (clamped ≤ 1e-6), `cloud_model_name`, `local_compile_timeout_ms`, and more |
| **Auth** | Anonymous-first, with upgrade-to-Google linking |
| **Firestore** | Verified runs only, enforced by security rules (`users/{uid}/runs`), with offline persistence |
| **Hosting** | The web app and the App Check bridge |

---

## Run locally

```bash
npm install
cp .env.example .env.local   # fill in your Firebase web config
npm run dev                  # http://localhost:5173
npm test                     # 148 unit + integration tests
npm run build                # dist/ = hosted web app AND unpacked Chrome extension
npm run deploy               # build + firebase deploy --only hosting
```

Without Firebase config, the app still runs. It uses Chrome's Prompt API directly, or the replay compiler, with no cloud stage.

### Chrome extension
Run `npm run build`, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick `dist/`.
The extension ID is pinned to `eeicobgdcdnljcfganbgkmnbpejmmanp` by the manifest key. MV3 can't run reCAPTCHA, so App Check tokens come from
`appcheck-bridge.html` on the hosted domain, which answers only that extension ID. No secret ships in the extension.

## Project layout
- `src/core/`: engine. Solver, RK4, linear algebra, schemas, prompts, airgap, state machine. No UI, no network.
- `src/firebase/`: AI Logic engines, App Check, Remote Config, Auth, Firestore, telemetry store, runtime.
- `src/adapters/`: Chrome Prompt API engine, Nano speed test, deterministic replay engine.
- `src/bridge/`: hosted App Check bridge for the extension.
- `src/ui/`: Surface 1 (pinned scroll story, 4K frame scrubbing) and Surface 2 (workbench, telemetry graph, audit logs).
- `docs/PHASE0_FINDINGS.md`: verified SDK research and architecture notes.

Third-party assets and their licences are listed in [ASSETS.md](ASSETS.md). Code is licensed under [Apache-2.0](LICENSE).
