# Aether: 2½-minute demo video script

**Before recording**
- Use Chrome, full screen, at 100% zoom. Open https://aether-hybridai-2026.web.app.
- Your laptop runs Gemini Nano at about 1.6 tokens/s, so a live Nano run takes about 4 minutes. For the live parts, switch **REPLAY COMPILER** on (the judge panel, right side). Shot 6 shows the real Nano result from your earlier run.
- Close other tabs. Record with Windows **Win + Alt + R** (Xbox Game Bar), or with OBS.
- Read the narration at a calm pace; each block is roughly the length of its shot.

---

### 1. Hook: the story (0:00–0:20)
**Do:** Start at the top of the page and scroll slowly through beats 1 → 3. Pause on "Physics gets the final word", where the reaction graph draws itself and the glass card counts up.
**Say:** "AI models write convincing science, but they don't respect the law of conservation of mass. Aether puts a physics engine between an on-device model and the cloud."

### 2. Into the workbench (0:20–0:30)
**Do:** Scroll back to beat 1 and click the **Hypoxic glycolysis** hotspot. The page morphs into the workbench.
**Say:** "Every hotspot opens a real scenario in the workbench."

### 3. The gate catches a hallucination (0:30–1:05)
**Do:** Click **RUN HYBRID PIPELINE ›**. Point at:
- stage 1 → **SIMULATED** (replay) · `ON_DEVICE`
- **Gate attempts #1**: `ELEMENT_IMBALANCE HK · H · −1`, `CHARGE_IMBALANCE −1`
- **#2 REPAIR → Δ = 0**
- the matrix of zeros and the RK4 sparklines.

**Say:** "Stage one compiles the hypothesis on the device using Firebase AI Logic in ONLY_ON_DEVICE mode. The deterministic gate finds a missing proton: hydrogen minus one, charge minus one. The exact residual goes back to the local model, which repairs it. No cloud call, no cost."

### 4. Only verified truth reaches the cloud (1:05–1:30)
**Do:** Scroll to **Stage 3 · Mechanistic synthesis**. Show `IN_CLOUD`, the protocol, and the HUD's latency and tokens. Then click **AUDIT LOGS** and show "What left this device", the verified graph JSON.
**Say:** "Only after the gate passes does Gemini in the cloud see the network, and it only gets the verified graph and the simulated steady state, never the raw text. It answers with testable protocols grounded in those numbers."

### 5. Physics blocks the impossible (1:30–1:50)
**Do:** Back in **HYBRID WORKBENCH**, choose **SEVERE-HYPOXIA ATP CRASH** and run it. Show **BLOCKED**, the line "ATP driven below zero at t = 9.6 min", and stage 3 **LOCKED**.
**Say:** "Here every atom balances, but the simulation shows ATP going negative at minute nine. That's physically impossible, so the cloud stays locked."

### 6. Real Gemini Nano, real hardware (1:50–2:10)
**Do:** Show your screenshot of the real Nano run: `ON_DEVICE · nano.only_on_device`, 3 attempts with `INVALID_FORMULA hypoxia` and `UNKNOWN_REFERENCE`, cloud **LOCKED**, 0 cloud calls. You can zoom into the image in the video editor.
**Say:** "This is real Gemini Nano on a CPU-only laptop. It tried to model 'hypoxia' as a molecule. Aether rejected it three times, and the hallucination never reached the cloud."

### 7. Airgap (2:10–2:25)
**Do:** Turn **OFFLINE AIRGAP** on and run **Forest carbon budget**. Show Δ = 0 in every pool, **BLOCKED REQ. 0**, and Stage 3 skipped with the reason "airgap engaged".
**Say:** "Pull the network and the local stages keep working. Every outgoing request is blocked and counted, and the count stays at zero."

### 8. Close (2:25–2:35)
**Do:** Click **STORY VIEW** to morph back, and end on the hero frame.
**Say:** "Aether. On-device AI proposes, physics decides, and the cloud only sees what's true. Built on Firebase AI Logic, App Check, Remote Config and Firestore."

---

**Submission checklist**
- [ ] Video uploaded (YouTube unlisted or Drive), 3 minutes or less
- [ ] Live app: https://aether-hybridai-2026.web.app
- [ ] Code: https://github.com/Obila34/aether
- [ ] Short description, taken from the README's first paragraph
