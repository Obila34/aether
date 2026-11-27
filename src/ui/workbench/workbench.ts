/**
 * Surface 2 — the interactive scientific workbench. Pure DOM, bound to:
 *   • AetherRuntime (runs, airgap, simulation, model download, persistence)
 *   • telemetryStore (live stage, inferenceSource, latency, tokens, conservation status)
 */

import type { PipelineStage, RunResult, StageRecord } from '../../core/hybridOrchestrator';
import { buildVerifiedGraph, type SynthesisFocus } from '../../core/prompts';
import { EXTERNAL_RESERVOIR } from '../../core/system';
import type { NetworkDomain, TelemetryPayload, Violation } from '../../core/types';
import type { AetherRuntime } from '../../firebase/runtime';
import { telemetryStore, type TelemetryState } from '../../firebase/telemetry';
import { SCENARIOS, scenarioById, type Scenario } from '../../scenarios';
import { countUp } from '../util/countUp';
import { $, h, s, toast } from '../util/dom';
import { fmtMs, fmtNum, sourceLabel } from '../util/format';
import { sparkline } from '../util/sparkline';
import { renderChart, renderTable, seriesColor, type ChartData } from './chart';

export type WorkbenchView = 'workbench' | 'telemetry' | 'audit';

const FOCI: Array<[SynthesisFocus | '', string]> = [
  ['', 'Off — verify locally only'],
  ['protocol_generation', 'Protocol generation'],
  ['pathway_cross_reference', 'Pathway cross-reference'],
  ['off_target_interactions', 'Off-target interactions'],
  ['literature_synthesis', 'Literature synthesis'],
];

/** Dark-surface steps of the same categorical hues (validated set) for sparklines on the glass card. */
const DARK_SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];

const lockIcon = (): SVGSVGElement =>
  s('svg', { class: 'lock', viewBox: '0 0 12 12', 'aria-hidden': 'true' }, s('rect', { x: 2, y: 5.5, width: 8, height: 5.5, rx: 1.2, fill: 'currentColor' }), s('path', { d: 'M4 5.5V4a2 2 0 0 1 4 0v1.5', stroke: 'currentColor', 'stroke-width': 1.2, fill: 'none' }));

function chartData(r: RunResult): ChartData | null {
  const tr = r.verification?.trajectory;
  const net = r.network;
  if (!tr || !net || tr.t.length < 2) return null;
  const fixed = new Set(net.kind === 'reaction' ? net.species.filter((x) => x.fixed).map((x) => x.id) : []);
  const cols = tr.variables.map((v, i) => ({ v, i })).filter(({ v }) => !fixed.has(v) && v !== EXTERNAL_RESERVOIR);
  return {
    t: tr.t,
    series: cols.map(({ v, i }) => ({ id: v, label: v, values: tr.y.map((row) => row[i]!) })),
    xLabel: 'time (min)',
    yLabel: net.kind === 'reaction' ? 'concentration (mM)' : `stock (${net.unit ?? net.currency})`,
  };
}

export class Workbench {
  private readonly root: HTMLElement;
  private readonly views: Record<WorkbenchView, HTMLElement>;
  private domain: NetworkDomain = 'reaction';
  private kind: TelemetryPayload['kind'] = 'hypothesis';
  private scenario: Scenario | null = null;
  private running = false;
  private result: RunResult | null = null;
  private disposeChart: (() => void) | null = null;
  private tableMode = false;
  private el: Record<string, HTMLElement> = {};

  constructor(
    root: HTMLElement,
    private readonly rt: AetherRuntime,
  ) {
    this.root = root;
    this.views = {
      workbench: this.buildMain(),
      telemetry: this.buildTelemetry(),
      audit: this.buildAudit(),
    };
    root.append(h('div', { class: 'wb' }, this.views.workbench, this.views.telemetry, this.views.audit));
    telemetryStore.subscribe((st, prev) => this.onTelemetry(st, prev));
    // Initial paint: pretend nothing was rendered yet, so panels whose data arrived before the
    // workbench existed (e.g. the device-capability probe) render immediately.
    const initial = telemetryStore.getState();
    this.onTelemetry(initial, { ...initial, capability: null, log: [] });
    this.loadScenario('glycolysis');
    this.renderResult();
  }

  show(view: WorkbenchView): void {
    for (const [k, el] of Object.entries(this.views)) el.hidden = k !== view;
    if (view === 'telemetry') this.renderTelemetry();
    if (view === 'audit') this.renderAudit();
  }

  loadScenario(id: string | null): void {
    const sc = id ? scenarioById(id) : null;
    if (!sc) return;
    this.scenario = sc;
    this.domain = sc.domain;
    this.kind = sc.kind;
    (this.el.text as HTMLTextAreaElement).value = sc.prompt;
    (this.el.focus as HTMLSelectElement).value = this.rt.cloudAvailable ? sc.synthesis : '';
    this.el.expect!.textContent = sc.expectation;
    this.el.expect!.hidden = false;
    this.syncInputControls();
  }

  // ───────────────────────────── Build: main view ─────────────────────────────

  private buildMain(): HTMLElement {
    const text = h('textarea', { class: 'input', id: 'wb-text', rows: 7, spellcheck: 'false', 'aria-label': 'Hypothesis or raw sensor log' });
    text.addEventListener('input', () => {
      this.scenario = null;
      this.el.expect!.hidden = true;
      this.syncInputControls();
    });
    const focus = h('select', { class: 'input', id: 'wb-focus', 'aria-label': 'Cloud synthesis focus' }, ...FOCI.map(([v, l]) => h('option', { value: v }, l)));
    const run = h('button', { class: 'btn btn--primary', type: 'button', id: 'wb-run' }, 'RUN HYBRID PIPELINE ›');
    run.addEventListener('click', () => void this.run());
    const save = h('button', { class: 'btn btn--ghost', type: 'button', id: 'wb-save', disabled: true, title: 'Save the verified run' }, 'SAVE');
    save.addEventListener('click', () => void this.save());
    const segReaction = h('button', { type: 'button', 'data-domain': 'reaction' }, 'REACTION NETWORK');
    const segFlux = h('button', { type: 'button', 'data-domain': 'flux' }, 'FLUX BUDGET');
    for (const b of [segReaction, segFlux]) {
      b.addEventListener('click', () => {
        this.domain = b.dataset.domain as NetworkDomain;
        this.kind = this.domain === 'flux' ? 'sensor_log' : 'hypothesis';
        this.scenario = null;
        this.el.expect!.hidden = true;
        this.syncInputControls();
      });
    }
    const presets = h(
      'div',
      { class: 'presets', role: 'group', 'aria-label': 'Scenarios' },
      ...SCENARIOS.map((sc) => {
        const b = h('button', { type: 'button', class: 'preset', 'data-scenario': sc.id, title: sc.expectation }, sc.label.toUpperCase());
        b.addEventListener('click', () => this.loadScenario(sc.id));
        return b;
      }),
    );
    const expect = h('p', { class: 'expect', hidden: true });
    const prep = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', hidden: true }, 'PREPARE LOCAL MODEL');
    prep.addEventListener('click', () => void this.prepare());
    const bench = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', hidden: true, id: 'wb-bench' }, 'TEST NANO SPEED');
    bench.addEventListener('click', () => void this.benchmark());
    const readiness = h('div', { class: 'readiness' }, h('div', { class: 'panel__head', style: 'margin-bottom:6px' }, h('p', { class: 'panel__title' }, 'DEVICE READINESS'), h('span', { class: 'chip chip--ghost', id: 'wb-avail' }, '…')), h('ul', { id: 'wb-reasons' }), h('div', { class: 'progress', hidden: true, id: 'wb-progress' }, h('i')), h('div', { style: 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap' }, prep, bench), h('p', { class: 'muted tiny', id: 'wb-bench-out', style: 'margin:8px 0 0' }));

    const backendChip = h('span', { class: 'chip chip--dark' }, this.rt.backend === 'firebase' ? 'FIREBASE AI LOGIC' : this.rt.backend === 'prompt-api' ? 'CHROME PROMPT API' : 'REPLAY ENGINE');
    const input = h(
      'section',
      { class: 'panel', 'aria-labelledby': 'wb-input-title' },
      h('div', { class: 'panel__head' }, h('p', { class: 'panel__title', id: 'wb-input-title' }, 'INPUT · STAGE 1'), backendChip),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Network family' }, segReaction, segFlux),
      h('span', { class: 'label' }, 'SCENARIOS'),
      presets,
      expect,
      h('label', { class: 'label', for: 'wb-text', id: 'wb-text-label' }, 'HYPOTHESIS'),
      text,
      h('label', { class: 'label', for: 'wb-focus' }, 'STAGE 3 · CLOUD SYNTHESIS'),
      focus,
      !this.rt.cloudAvailable ? h('p', { class: 'muted tiny', style: 'margin:8px 0 0' }, 'Cloud is unavailable in this build because no Firebase config was found. Stages 1 and 2 still run in full.') : null,
      h('div', { class: 'actions' }, run, save),
      readiness,
    );
    Object.assign(this.el, { text, focus, run, save, expect, prep, bench, segReaction, segFlux, presets });

    // Center column
    const rail = h('div', { class: 'rail', id: 'wb-rail' }, this.stageCard(1, 'Local compile', 'ONLY_ON_DEVICE · responseConstraint'), this.stageCard(2, 'Deterministic gate', 'E·S = 0 · RK4 · λ(J)'), this.stageCard(3, 'Cloud synthesis', 'ONLY_IN_CLOUD · responseSchema'));
    const matrix = h('div', { class: 'matrix-wrap' }, h('div', { class: 'matrix-card', id: 'wb-matrix' }));
    const attempts = h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'GATE ATTEMPTS · LOCAL SELF-CORRECTION'), h('span', { class: 'chip chip--ghost', id: 'wb-attempt-count' }, '0 / —')), h('ol', { class: 'attempts', id: 'wb-attempts' }));
    const center = h('div', { class: 'wb-col' }, rail, matrix, attempts);

    // Right column
    const airgap = h('input', { type: 'checkbox', class: 'switch', id: 'wb-airgap', 'aria-describedby': 'wb-airgap-d' }) as HTMLInputElement;
    airgap.addEventListener('change', () => void this.rt.setAirgap(airgap.checked).then(() => toast(airgap.checked ? 'Airgap on: every page-script network channel is blocked and counted.' : 'Airgap off. Network restored.')));
    const sim = h('input', { type: 'checkbox', class: 'switch', id: 'wb-sim', 'aria-describedby': 'wb-sim-d' }) as HTMLInputElement;
    sim.checked = this.rt.simulation;
    sim.addEventListener('change', () => {
      this.rt.setSimulation(sim.checked);
      telemetryStore.setState({});
      toast(sim.checked ? 'Stage 1 now uses the deterministic replay engine, labelled SIMULATED.' : 'Stage 1 now uses the real on-device model.');
    });
    const judge = h(
      'section',
      { class: 'judge', 'aria-label': 'Live judge controls' },
      h('i', { class: 'judge__corner judge__corner--tl' }),
      h('i', { class: 'judge__corner judge__corner--tr' }),
      h('i', { class: 'judge__corner judge__corner--bl' }),
      h('i', { class: 'judge__corner judge__corner--br' }),
      h('i', { class: 'judge__cross', 'aria-hidden': 'true' }),
      h('p', { class: 'panel__title' }, 'LIVE JUDGE HUD · inferenceSource'),
      h('p', { class: 'judge__source', id: 'jh-source', 'aria-live': 'polite' }, '—'),
      h('p', { class: 'judge__sub', id: 'jh-sub' }, 'no inference yet'),
      h(
        'dl',
        { class: 'judge__grid' },
        h('div', {}, h('dt', {}, 'LATENCY'), h('dd', { id: 'jh-latency' }, '—')),
        h('div', {}, h('dt', {}, 'TOKENS'), h('dd', { id: 'jh-tokens' }, '0')),
        h('div', {}, h('dt', {}, 'CLOUD CALLS'), h('dd', { id: 'jh-cloud' }, '0')),
        h('div', {}, h('dt', {}, 'NETWORK'), h('dd', { id: 'jh-net' }, '—')),
        h('div', {}, h('dt', {}, 'STAGE'), h('dd', { id: 'jh-stage' }, 'IDLE')),
        h('div', {}, h('dt', {}, 'BLOCKED REQ.'), h('dd', { id: 'jh-blocked' }, '0')),
      ),
      h('label', { class: 'toggle', for: 'wb-airgap' }, h('span', { class: 'toggle__text' }, 'OFFLINE AIRGAP', h('small', { id: 'wb-airgap-d' }, 'Blocks fetch, XHR, beacons and sockets. Stages 1 and 2 keep running.')), airgap),
      h('label', { class: 'toggle', for: 'wb-sim' }, h('span', { class: 'toggle__text' }, 'REPLAY COMPILER', h('small', { id: 'wb-sim-d' }, 'Use on devices without Gemini Nano. Every result is labelled SIMULATED.')), sim),
    );
    const synth = h('section', { class: 'panel synth', 'aria-labelledby': 'wb-synth-title' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title', id: 'wb-synth-title' }, 'STAGE 3 · MECHANISTIC SYNTHESIS'), h('span', { class: 'chip chip--ghost', id: 'wb-synth-chip' }, 'LOCKED')), h('div', { id: 'wb-synth' }));
    const right = h('div', { class: 'wb-col' }, judge, synth);
    Object.assign(this.el, { airgap, sim });

    return h('section', { class: 'wb-view', 'data-view': 'workbench' }, h('div', { class: 'wb-grid' }, input, center, right));
  }

  private stageCard(n: number, name: string, mode: string): HTMLElement {
    return h(
      'article',
      { class: 'stage-card', 'data-stage': String(n), 'data-state': 'idle' },
      h('div', { class: 'stage-card__top' }, h('span', { class: 'stage-card__num' }, `0${n}`), h('span', { class: 'chip chip--ghost', 'data-role': 'status' }, n === 3 ? 'LOCKED' : 'IDLE')),
      h('h3', { class: 'stage-card__name' }, name),
      h('p', { class: 'stage-card__mode' }, mode),
      h('div', { class: 'stage-card__meta', 'data-role': 'meta' }, h('span', {}, '—')),
    );
  }

  // ───────────────────────────── Build: telemetry & audit ─────────────────────────────

  private buildTelemetry(): HTMLElement {
    const toggle = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', id: 'tg-toggle' }, 'TABLE VIEW');
    toggle.addEventListener('click', () => {
      this.tableMode = !this.tableMode;
      toggle.textContent = this.tableMode ? 'CHART VIEW' : 'TABLE VIEW';
      this.renderTelemetry();
    });
    return h(
      'section',
      { class: 'wb-view', 'data-view': 'telemetry', hidden: true },
      h('div', { class: 'view-head' }, h('div', {}, h('p', { class: 'panel__title' }, 'TELEMETRY GRAPH · RK4 TRAJECTORY'), h('h2', { id: 'tg-title' }, 'No run yet')), toggle),
      h('section', { class: 'panel' }, h('div', { id: 'tg-chart' })),
      h(
        'div',
        { class: 'split' },
        h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'STEADY STATE · t_end')), h('div', { id: 'tg-ss' })),
        h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'JACOBIAN SPECTRUM λ(J)')), h('div', { id: 'tg-eig' })),
      ),
    );
  }

  private buildAudit(): HTMLElement {
    const exportBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button' }, 'EXPORT RUN JSON');
    exportBtn.addEventListener('click', () => this.exportRun());
    return h(
      'section',
      { class: 'wb-view', 'data-view': 'audit', hidden: true },
      h('div', { class: 'view-head' }, h('div', {}, h('p', { class: 'panel__title' }, 'AUDIT LOGS'), h('h2', {}, 'Every decision, in order.')), exportBtn),
      h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'LAST RUN · STAGE TRACE')), h('div', { id: 'au-trace' })),
      h(
        'div',
        { class: 'split' },
        h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'WHAT LEFT THIS DEVICE')), h('div', { id: 'au-payload' })),
        h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'SAVED VERIFIED RUNS')), h('div', { id: 'au-history' })),
      ),
    );
  }

  // ───────────────────────────── Actions ─────────────────────────────

  private syncInputControls(): void {
    this.el.segReaction!.setAttribute('aria-pressed', String(this.domain === 'reaction'));
    this.el.segFlux!.setAttribute('aria-pressed', String(this.domain === 'flux'));
    this.el.presets!.querySelectorAll<HTMLElement>('.preset').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scenario === this.scenario?.id)));
    $('#wb-text-label', this.root).textContent = this.kind === 'sensor_log' ? 'RAW SENSOR LOG' : 'HYPOTHESIS';
  }

  private async run(): Promise<void> {
    if (this.running) return;
    const text = (this.el.text as HTMLTextAreaElement).value.trim();
    if (!text) return toast('Enter a hypothesis or paste a sensor log first.');
    const focus = (this.el.focus as HTMLSelectElement).value as SynthesisFocus | '';
    this.running = true;
    this.result = null;
    this.el.run!.classList.add('is-busy');
    (this.el.run as HTMLButtonElement).disabled = true;
    (this.el.save as HTMLButtonElement).disabled = true;
    this.renderResult();
    try {
      const r = await this.rt.run({ payload: { kind: this.kind, domain: this.domain, text, source: 'workbench' }, synthesis: focus || null });
      this.result = r;
      this.renderResult();
      const msg: Record<RunResult['status'], string> = {
        VERIFIED_LOCAL: 'Verified on this device: Δ = 0, trajectory admissible.',
        SYNTHESIZED: 'Verified locally, then synthesised in the cloud.',
        SYNTHESIS_FAILED: 'Verified locally. Cloud synthesis failed, and the verified result is kept.',
        BLOCKED: 'Blocked: conservation still fails after local repair. Nothing was sent to the cloud.',
        FAILED: r.error?.message ?? 'Run failed.',
      };
      toast(msg[r.status], 4200);
    } catch (e) {
      toast(`Run failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
      this.renderMatrix();
      this.el.run!.classList.remove('is-busy');
      (this.el.run as HTMLButtonElement).disabled = false;
    }
  }

  private async save(): Promise<void> {
    if (!this.result?.verification?.isValid) return;
    try {
      const out = await this.rt.save(this.result);
      toast(out.destination === 'firestore' ? `Saved to Firestore: ${out.path}` : out.destination === 'firestore_queued' ? 'Saved to the offline cache. It will sync to Firestore when you reconnect.' : out.error ? `Firestore save failed (${out.error}). Kept on this device.` : 'Saved on this device.', out.error ? 7000 : undefined);
      (this.el.save as HTMLButtonElement).disabled = true;
    } catch (e) {
      toast(`Save failed: ${(e as Error).message}`);
    }
  }

  private async benchmark(): Promise<void> {
    const btn = this.el.bench as HTMLButtonElement;
    const out = $('#wb-bench-out', this.root);
    btn.disabled = true;
    btn.classList.add('is-busy');
    out.textContent = 'Measuring on-device generation speed…';
    try {
      const b = await this.rt.benchmarkLocalModel();
      const limit = telemetryStore.getState().config.localCompileTimeoutMs / 1000;
      // A compact glycolysis network is ≈ 350 tokens; flag machines that can't make it within the time limit.
      const needS = Math.round(350 / Math.max(0.1, b.estTokensPerSec));
      out.textContent =
        `Nano: model load ${b.createMs} ms · ≈ ${b.estTokensPerSec} tokens/s · a typical compile needs ≈ ${needS} s (limit ${limit} s)` +
        (needS > limit ? ' · too slow: raise local_compile_timeout_ms or use the replay compiler.' : '.');
    } catch (e) {
      out.textContent = `Speed test failed: ${(e as Error).message}`;
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  private async prepare(): Promise<void> {
    const bar = $('#wb-progress', this.root);
    bar.hidden = false;
    try {
      await this.rt.prepareLocalModel((f) => bar.style.setProperty('--v', `${Math.round(f * 100)}%`));
      bar.style.setProperty('--v', '100%');
      toast('The on-device model is ready.');
      telemetryStore.getState().setCapability({ ...telemetryStore.getState().capability!, availability: 'available', ready: true, reasons: [], remediation: [] });
    } catch (e) {
      toast(`Model preparation failed: ${(e as Error).message}`);
    }
  }

  private exportRun(): void {
    if (!this.result) return toast('Run the pipeline first.');
    const blob = new Blob([JSON.stringify(this.result, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `aether-${this.result.runId}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ───────────────────────────── Live telemetry ─────────────────────────────

  private onTelemetry(st: TelemetryState, prev: TelemetryState): void {
    // Judge HUD
    const src = $('#jh-source', this.root);
    const lastRec = [...st.log].reverse().find((r) => r.engineId !== undefined && r.runId === st.runId);
    src.textContent = sourceLabel(st.inferenceSource);
    src.dataset.source = st.inferenceSource ?? '';
    $('#jh-sub', this.root).textContent = lastRec ? `${lastRec.simulated ? 'SIMULATED · ' : ''}${lastRec.engineId} · ${lastRec.mode}` : this.rt.simulation ? 'replay compiler armed · SIMULATED' : 'no inference yet';
    $('#jh-latency', this.root).textContent = fmtMs(st.lastLatencyMs);
    $('#jh-tokens', this.root).textContent = `${st.tokens.total}${st.tokens.estimated ? '*' : ''}`;
    $('#jh-cloud', this.root).textContent = String(st.cloudCalls);
    $('#jh-net', this.root).textContent = st.airgap ? 'AIRGAP' : st.online ? 'ONLINE' : 'OFFLINE';
    $('#jh-stage', this.root).textContent = st.stage.replace('_', ' ');
    $('#jh-blocked', this.root).textContent = String(this.rt.airgap.attempts.length);
    (this.el.airgap as HTMLInputElement).checked = st.airgap;
    (this.el.sim as HTMLInputElement).checked = this.rt.simulation;

    // Device readiness
    const cap = st.capability;
    if (cap && cap !== prev.capability) {
      const chip = $('#wb-avail', this.root);
      chip.textContent = cap.availability.toUpperCase();
      chip.className = `chip ${cap.ready ? '' : 'chip--ghost'}`;
      const reasons = $('#wb-reasons', this.root);
      reasons.replaceChildren(
        ...(cap.ready ? [h('li', {}, `Chrome ${cap.chromeMajorVersion ?? '?'} · on-device model available · probe ${cap.probeLatencyMs} ms`)] : [...cap.reasons, ...cap.remediation].map((t) => h('li', {}, t))),
      );
      this.el.prep!.hidden = !(cap.availability === 'downloadable' || cap.availability === 'downloading');
      this.el.bench!.hidden = cap.availability !== 'available';
    }

    if (st.runId) this.renderRail(st);
    if (st.runId && st.log !== prev.log) this.renderAttempts(st);
  }

  private runRecords(st: TelemetryState): Array<StageRecord & { runId: string }> {
    return st.log.filter((r) => r.runId === st.runId);
  }

  private renderRail(st: TelemetryState): void {
    const recs = this.runRecords(st);
    const stage: PipelineStage = st.stage;
    const done = stage === 'COMPLETE' || stage === 'BLOCKED' || stage === 'FAILED';
    const set = (n: number, state: string, chip: string, chipClass: string, meta: Array<[string, string]>, locked = false) => {
      const card = $(`.stage-card[data-stage="${n}"]`, this.root);
      card.dataset.state = state;
      const c = $('[data-role="status"]', card);
      c.className = `chip ${chipClass}`;
      c.replaceChildren(...(locked ? [lockIcon(), chip] : [chip]));
      $('[data-role="meta"]', card).replaceChildren(...meta.map(([k, v]) => h('span', {}, `${k} `, h('b', {}, v))));
    };

    const s1 = recs.filter((r) => r.stage === 'LOCAL_COMPILE' || r.stage === 'LOCAL_REPAIR');
    const s1Err = s1.some((r) => r.outcome === 'error');
    const s1Lat = s1.reduce((a, r) => a + r.latencyMs, 0);
    const sim = s1.some((r) => r.simulated);
    set(
      1,
      stage === 'LOCAL_COMPILE' || stage === 'LOCAL_REPAIR' ? 'running' : s1Err ? 'fail' : s1.length ? 'pass' : 'idle',
      stage === 'LOCAL_COMPILE' ? 'COMPILING' : stage === 'LOCAL_REPAIR' ? 'REPAIRING' : s1Err ? 'FAILED' : s1.length ? (sim ? 'SIMULATED' : 'COMPILED') : 'IDLE',
      stage === 'LOCAL_COMPILE' || stage === 'LOCAL_REPAIR' ? 'chip--dark' : s1Err ? 'chip--danger' : s1.length ? (sim ? 'chip--sim' : '') : 'chip--ghost',
      [
        ['calls', String(s1.filter((r) => r.outcome !== 'skipped').length)],
        ['src', sourceLabel(s1.at(-1)?.inferenceSource)],
        ['Σt', fmtMs(s1Lat)],
      ],
    );

    const gates = recs.filter((r) => r.stage === 'DETERMINISTIC_GATE');
    const lastGate = gates.at(-1);
    const gatePass = lastGate?.outcome === 'ok';
    set(
      2,
      stage === 'DETERMINISTIC_GATE' ? 'running' : gatePass ? 'pass' : lastGate && (done || stage === 'LOCAL_REPAIR') ? 'fail' : 'idle',
      stage === 'DETERMINISTIC_GATE' ? 'VERIFYING' : gatePass ? 'Δ = 0 · PASS' : lastGate ? (stage === 'BLOCKED' ? 'BLOCKED' : 'VIOLATION') : 'IDLE',
      stage === 'DETERMINISTIC_GATE' ? 'chip--dark' : gatePass ? '' : lastGate ? 'chip--danger' : 'chip--ghost',
      [
        ['attempts', String(gates.length)],
        ['violations', String(lastGate?.violationCount ?? 0)],
        ['Σt', fmtMs(gates.reduce((a, r) => a + r.latencyMs, 0))],
      ],
    );

    const s3 = recs.filter((r) => r.stage === 'CLOUD_SYNTHESIS');
    const s3Last = s3.at(-1);
    const status = st.lastResult?.runId === st.runId ? st.lastResult.status : null;
    const s3State =
      stage === 'CLOUD_SYNTHESIS' ? 'running' : status === 'SYNTHESIZED' ? 'pass' : status === 'SYNTHESIS_FAILED' ? 'fail' : s3Last?.outcome === 'skipped' ? 'idle' : 'idle';
    const s3Chip =
      stage === 'CLOUD_SYNTHESIS' ? 'SYNTHESISING' : status === 'SYNTHESIZED' ? 'SYNTHESISED' : status === 'SYNTHESIS_FAILED' ? 'FAILED' : s3Last?.outcome === 'skipped' ? 'SKIPPED' : gatePass ? 'UNLOCKED' : 'LOCKED';
    set(
      3,
      s3State,
      s3Chip,
      stage === 'CLOUD_SYNTHESIS' ? 'chip--dark' : status === 'SYNTHESIZED' ? '' : status === 'SYNTHESIS_FAILED' ? 'chip--danger' : 'chip--ghost',
      s3Last?.outcome === 'skipped' ? [['why', s3Last.detail]] : [['src', sourceLabel(s3Last?.inferenceSource)], ['t', fmtMs(s3Last?.latencyMs)], ['tokens', String(s3Last?.usage?.totalTokens ?? 0)]],
      s3Chip === 'LOCKED',
    );
  }

  private renderAttempts(st: TelemetryState): void {
    const gates = this.runRecords(st).filter((r) => r.stage === 'DETERMINISTIC_GATE');
    const max = st.config.maxLocalRetries + 1;
    $('#wb-attempt-count', this.root).textContent = `${gates.length} / ${max}`;
    const list = $('#wb-attempts', this.root);
    if (gates.length === 0) {
      list.replaceChildren(h('li', { class: 'empty' }, 'Run the pipeline to watch the gate audit each attempt.'));
      return;
    }
    list.replaceChildren(
      ...gates.map((g, i) => {
        const ok = g.outcome === 'ok';
        const tag = h('span', { class: 'attempt__tag' }, `#${i + 1} ${i === 0 ? 'COMPILE' : 'REPAIR'}`, h('br'), h('span', { class: ok ? 'chip' : 'chip chip--danger', style: 'margin-top:6px' }, ok ? 'Δ = 0' : `${g.violationCount} ERR`));
        const body = ok
          ? h('ul', {}, h('li', {}, 'Every element and charge balances, the trajectory stays finite and non-negative, and moieties are preserved.'), h('li', { class: 'muted' }, g.detail))
          : h('ul', {}, ...(g.violations ?? []).map((v: Violation) => h('li', {}, h('span', { class: 'code' }, v.code), `${v.target}${v.element ? ` · ${v.element}` : ''}${v.residual !== undefined ? ` · residual ${fmtNum(v.residual)}` : ''}`)));
        return h('li', { class: `attempt${ok ? ' is-ok' : ''}` }, tag, body);
      }),
    );
  }

  // ───────────────────────────── Results ─────────────────────────────

  private renderResult(): void {
    this.renderMatrix();
    this.renderSynthesis();
    if (!this.result) {
      const st = telemetryStore.getState();
      if (!st.runId) this.renderAttempts(st);
    }
    (this.el.save as HTMLButtonElement).disabled = !this.result?.verification?.isValid;
    if (!this.views.telemetry.hidden) this.renderTelemetry();
    if (!this.views.audit.hidden) this.renderAudit();
  }

  private renderMatrix(): void {
    const card = $('#wb-matrix', this.root);
    const r = this.result;
    const head = (chip: HTMLElement) => h('div', { class: 'panel__head' }, h('p', { class: 'panel__title' }, 'CONSERVATION MATRIX & TRAJECTORIES'), chip);
    if (!r || !r.network) {
      card.replaceChildren(
        head(
          r?.error && !this.running
            ? h('span', { class: 'chip chip--danger' }, r.error.code === 'LOCAL_TIMEOUT' ? 'TIMED OUT' : 'FAILED')
            : h('span', { class: 'chip chip--ghost', style: 'color:var(--on-dark-muted);box-shadow:inset 0 0 0 1px var(--line)' }, this.running ? 'RUNNING…' : 'AWAITING RUN'),
        ),
        h('p', { class: 'empty' }, r?.error ? r.error.message : this.running ? 'Compiling on-device, then verifying…' : 'Element × reaction residuals, conserved moieties and RK4 curves appear here.'),
      );
      return;
    }
    const v = r.verification!;
    const a = v.audit;
    const net = r.network;
    const pass = v.isValid;
    const chip = h('span', { class: pass ? 'chip' : 'chip chip--danger' }, pass ? 'Δ = 0 · VERIFIED' : r.status === 'BLOCKED' ? 'BLOCKED' : 'VIOLATED');

    const residuals = net.kind === 'reaction' ? Object.values(a.elementResiduals).flatMap((x) => Object.values(x)) : Object.values(a.poolResiduals ?? {});
    const maxDelta = residuals.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    const ss = v.trajectory?.steadyState;
    const metricDefs: Array<[string, number, number, string, boolean]> = [
      ['MAX |Δ|', maxDelta, maxDelta >= 1 || maxDelta === 0 ? 0 : 3, '', maxDelta > 0],
      [net.kind === 'reaction' ? 'SPECIES' : 'POOLS', net.kind === 'reaction' ? net.species.length : net.pools.length, 0, '', false],
      [net.kind === 'reaction' ? 'REACTIONS' : 'FLUXES', a.reactionOrder.length, 0, '', false],
      ['RANK S', a.rank, 0, '', false],
      ['MOIETIES', a.conservedMoieties.length, 0, '', false],
      ['STEADY @', ss?.timeToSteady ?? 0, 1, ss?.timeToSteady !== null && ss?.timeToSteady !== undefined ? ' min' : '', false],
    ];
    const metrics = h('dl', { class: 'metrics' }, ...metricDefs.map(([k, , , , bad]) => h('div', { class: 'metric' }, h('dt', {}, k), h('dd', { class: bad ? 'bad' : '' }, '0'))));

    // Matrix table
    let table: HTMLElement;
    if (net.kind === 'reaction') {
      const rows = net.reactions;
      if (Object.keys(a.elementResiduals).length === 0 && !rows.some((x) => x.exchange)) {
        table = h('p', { class: 'empty' }, 'The structure failed before balancing could run. See the violations below.');
      } else {
        table = h(
          'table',
          { class: 'mtable' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Δ products − reactants'), ...a.elements.map((e) => h('th', { scope: 'col' }, e === 'charge' ? 'z' : e)))),
          h(
            'tbody',
            {},
            ...rows.map((rx) => {
              const res = a.elementResiduals[rx.id];
              return h(
                'tr',
                {},
                h('th', { scope: 'row' }, rx.id),
                ...a.elements.map((e) => {
                  if (rx.exchange) return h('td', { class: 'na', title: 'Declared boundary exchange (exempt)' }, 'EXCH');
                  if (!res) return h('td', { class: 'na' }, '·');
                  const val = res[e] ?? 0;
                  return h('td', { class: val === 0 ? 'ok' : 'bad', title: `${rx.id} · ${e}: ${val}` }, val === 0 ? '0' : fmtNum(val));
                }),
              );
            }),
          ),
        );
      }
    } else {
      const obs = net.observedAccumulation ?? {};
      table = h(
        'table',
        { class: 'mtable' },
        h('thead', {}, h('tr', {}, h('th', {}, `${net.currency} budget`), h('th', {}, 'observed'), h('th', {}, 'in − out'), h('th', {}, 'Δ'))),
        h(
          'tbody',
          {},
          ...net.pools.map((p) => {
            const d = a.poolResiduals?.[p.id];
            const o = obs[p.id];
            return h(
              'tr',
              {},
              h('th', { scope: 'row' }, p.id),
              h('td', { class: 'na' }, o === undefined ? '—' : fmtNum(o)),
              h('td', { class: 'na' }, o === undefined || d === undefined ? '—' : fmtNum(o - d)),
              h('td', { class: d === undefined ? 'na' : d === 0 ? 'ok' : 'bad' }, d === undefined ? '—' : d === 0 ? '0' : fmtNum(d)),
            );
          }),
          a.globalResidual !== undefined ? h('tr', {}, h('th', { scope: 'row' }, 'SYSTEM'), h('td', { class: 'na' }, ''), h('td', { class: 'na' }, ''), h('td', { class: a.globalResidual === 0 ? 'ok' : 'bad' }, a.globalResidual === 0 ? '0' : fmtNum(a.globalResidual))) : null,
        ),
      );
    }

    // Sparklines
    const cd = chartData(r);
    const sparks = h('div', { class: 'sparks' });
    if (cd) {
      cd.series.slice(0, 8).forEach((sr, i) => {
        const svg = s('svg', { viewBox: '0 0 150 38', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
        sparks.append(h('div', { class: 'spark-tile' }, h('div', { class: 'spark-tile__head' }, h('b', {}, sr.label), h('span', {}, `${fmtNum(sr.values.at(-1)!)} ${net.kind === 'reaction' ? 'mM' : ''}`)), svg));
        requestAnimationFrame(() => sparkline(svg, sr.values, { width: 150, height: 38, pad: 3, stroke: DARK_SERIES[i % DARK_SERIES.length], duration: 1200 + i * 120, min: 0 }));
      });
    } else {
      sparks.append(h('p', { class: 'empty', style: 'grid-column:1/-1' }, 'No trajectory yet. A network is only integrated once its static audit passes.'));
    }
    const tr = v.trajectory;
    const failure = tr?.status === 'failed' ? h('p', { class: 'tiny', style: 'margin:12px 0 0;color:#ffb4a8' }, `Integration stopped: ${tr.anomalies[0]?.message ?? 'anomaly'}`) : null;

    card.replaceChildren(head(chip), metrics, h('div', { class: 'mtable-wrap' }, table), sparks, failure ?? '');
    const dds = metrics.querySelectorAll<HTMLElement>('dd');
    metricDefs.forEach(([, val, dec, suffix], i) => countUp(dds[i]!, val, { decimals: dec, suffix, from: 0 }));
  }

  private renderSynthesis(): void {
    const box = $('#wb-synth', this.root);
    const chip = $('#wb-synth-chip', this.root);
    const r = this.result;
    const setChip = (t: string, cls = 'chip--ghost') => {
      chip.textContent = t;
      chip.className = `chip ${cls}`;
    };
    if (!r) {
      setChip(this.running ? 'WAITING ON GATE' : 'LOCKED');
      box.replaceChildren(h('p', { class: 'empty' }, 'The cloud unlocks only after the deterministic gate passes.'));
      return;
    }
    if (r.synthesis) {
      setChip('IN_CLOUD · VERIFIED INPUT', '');
      const sy = r.synthesis;
      box.replaceChildren(
        h('p', {}, sy.summary),
        h('h4', {}, 'MECHANISTIC INSIGHTS'),
        ...sy.mechanisticInsights.map((i) => h('div', { class: 'insight' }, h('span', { class: i.confidence === 'high' ? 'chip' : 'chip chip--ghost' }, i.confidence.toUpperCase()), h('span', {}, i.claim, h('span', { class: 'muted' }, ` (${i.basis})`)))),
        h('h4', {}, 'PROTOCOLS'),
        ...sy.protocols.map((p, i) =>
          h(
            'details',
            { class: 'protocol', ...(i === 0 ? { open: true } : {}) },
            h('summary', {}, p.title),
            h('div', {}, h('p', { class: 'muted' }, p.objective), h('ol', {}, ...p.steps.map((x) => h('li', {}, x))), h('p', {}, h('b', {}, 'Readouts: '), p.readouts.join(', ')), h('p', {}, h('b', {}, 'Expected: '), p.expectedOutcome)),
          ),
        ),
        sy.crossReferences.length ? h('h4', {}, 'CROSS-REFERENCES') : '',
        sy.crossReferences.length ? h('ul', {}, ...sy.crossReferences.map((c) => h('li', {}, h('b', {}, c.topic), ` — ${c.relevance}`))) : '',
        sy.risks.length ? h('h4', {}, 'RISKS') : '',
        sy.risks.length ? h('ul', {}, ...sy.risks.map((x) => h('li', {}, x))) : '',
      );
      return;
    }
    const reasons = r.cloud.eligibility.reasons;
    if (r.status === 'SYNTHESIS_FAILED') {
      setChip('FAILED', 'chip--danger');
      box.replaceChildren(h('p', { class: 'empty' }, `Cloud synthesis failed: ${r.error?.message ?? 'unknown error'}. The verified local result is kept.`));
    } else if (r.status === 'BLOCKED' || r.status === 'FAILED') {
      setChip('LOCKED');
      box.replaceChildren(h('p', { class: 'empty' }, r.status === 'BLOCKED' ? 'Locked. The network still violates conservation, so no tokens were sent to the cloud.' : `Locked. ${r.error?.message ?? ''}`));
    } else {
      setChip('SKIPPED');
      box.replaceChildren(h('p', { class: 'empty' }, `Verified locally. The cloud was skipped: ${reasons.join('; ') || 'not requested'}.`));
    }
  }

  // ───────────────────────────── Telemetry & audit views ─────────────────────────────

  private renderTelemetry(): void {
    this.disposeChart?.();
    this.disposeChart = null;
    const r = this.result;
    const chartRoot = $('#tg-chart', this.root);
    $('#tg-title', this.root).textContent = r?.network?.title ?? 'No run yet';
    const cd = r ? chartData(r) : null;
    if (!cd) {
      chartRoot.replaceChildren(h('p', { class: 'empty' }, 'Run a scenario in the Hybrid Workbench to see its RK4 trajectory here.'));
      $('#tg-ss', this.root).replaceChildren();
      $('#tg-eig', this.root).replaceChildren();
      return;
    }
    if (this.tableMode) renderTable(chartRoot, cd);
    else this.disposeChart = renderChart(chartRoot, cd, { height: 360 });

    const ss = r!.verification!.trajectory!.steadyState;
    $('#tg-ss', this.root).replaceChildren(
      ss
        ? h(
            'div',
            { class: 'tbl-wrap' },
            h(
              'table',
              { class: 'tbl' },
              h('thead', {}, h('tr', {}, h('th', {}, 'variable'), h('th', { class: 'num' }, 'x(t_end)'))),
              h('tbody', {}, ...cd.series.map((sr, i) => h('tr', {}, h('td', {}, h('span', { class: 'swatch swatch--dot', style: `display:inline-block;margin-right:8px;background:${seriesColor(i)}` }), sr.label), h('td', { class: 'num' }, fmtNum(ss.final[sr.id]!, 5))))),
            ),
            h('p', { class: 'muted tiny', style: 'margin:12px 0 0' }, `steady: ${ss.isSteady ? 'yes' : 'no'} · t_ss ${ss.timeToSteady === null ? '—' : `${ss.timeToSteady.toFixed(2)} min`} · moiety drift ${ss.moietyDrift.toExponential(1)} · max rel. rate ${ss.maxRelativeRate.toExponential(1)}/min`),
          )
        : h('p', { class: 'empty' }, `Integration failed: ${r!.verification!.trajectory!.anomalies[0]?.message ?? ''}`),
    );
    $('#tg-eig', this.root).replaceChildren(
      ss?.eigenvalues
        ? h(
            'div',
            {},
            h('p', { style: 'margin:0 0 10px' }, h('span', { class: ss.stability === 'unstable' ? 'chip chip--danger' : 'chip' }, ss.stability.toUpperCase()), h('span', { class: 'muted tiny' }, `  max Re λ = ${fmtNum(ss.maxRealEigenvalue)} · stiffness ${ss.stiffnessRatio === null ? '—' : fmtNum(ss.stiffnessRatio)}`)),
            h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', { class: 'num' }, 'Re λ'), h('th', { class: 'num' }, 'Im λ'))), h('tbody', {}, ...ss.eigenvalues.map((e, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', { class: 'num' }, fmtNum(e.re, 4)), h('td', { class: 'num' }, fmtNum(e.im, 4))))))),
            h('p', { class: 'muted tiny', style: 'margin:10px 0 0' }, 'Zero modes are expected: each conserved moiety contributes one.'),
          )
        : h('p', { class: 'empty' }, '—'),
    );
  }

  private renderAudit(): void {
    const r = this.result;
    const trace = $('#au-trace', this.root);
    if (!r) {
      trace.replaceChildren(h('p', { class: 'empty' }, 'No run yet.'));
    } else {
      trace.replaceChildren(
        h(
          'div',
          { class: 'tbl-wrap' },
          h(
            'table',
            { class: 'tbl' },
            h('thead', {}, h('tr', {}, ...['#', 'stage', 'attempt', 'engine', 'mode', 'inferenceSource', 'latency', 'outcome', 'detail'].map((x) => h('th', {}, x)))),
            h(
              'tbody',
              {},
              ...r.trace.map((t, i) =>
                h(
                  'tr',
                  { class: t.outcome === 'error' || t.outcome === 'rejected' ? 'is-error' : '' },
                  h('td', {}, String(i + 1)),
                  h('td', {}, t.stage),
                  h('td', {}, String(t.attempt)),
                  h('td', {}, t.engineId ?? '—'),
                  h('td', {}, t.mode ?? '—'),
                  h('td', {}, t.simulated ? `${sourceLabel(t.inferenceSource)} (SIM)` : sourceLabel(t.inferenceSource)),
                  h('td', { class: 'num' }, fmtMs(t.latencyMs)),
                  h('td', {}, t.outcome),
                  h('td', {}, t.detail),
                ),
              ),
            ),
          ),
          h('p', { class: 'muted tiny', style: 'margin:12px 0 0' }, `run ${r.runId} · status ${r.status} · total ${fmtMs(r.totalLatencyMs)} · compile attempts ${r.compileAttempts} · airgap ${r.airgap.engaged ? 'ON' : 'off'} · blocked requests ${r.airgap.blockedAttempts.length}`),
        ),
      );
    }

    const payload = $('#au-payload', this.root);
    if (r && r.cloud.calls > 0 && r.verification?.isValid) {
      payload.replaceChildren(
        h('p', { class: 'muted tiny', style: 'margin:0 0 10px' }, 'This is the exact verified graph sent to Gemini (ONLY_IN_CLOUD). The raw input text and the model\'s prose were removed before sending.'),
        h('pre', { class: 'payload' }, JSON.stringify(buildVerifiedGraph(r.verification), null, 2)),
      );
    } else {
      payload.replaceChildren(
        h('p', { style: 'margin:0;font:500 28px var(--font-sans)' }, 'Nothing.'),
        h('p', { class: 'muted tiny' }, r ? `Last run: ${r.cloud.calls} cloud calls, ${r.airgap.blockedAttempts.length} blocked network attempts${r.airgap.engaged ? ', airgap engaged' : ''}.` : 'No run yet.'),
      );
    }

    const hist = this.rt.listSaved();
    $('#au-history', this.root).replaceChildren(
      hist.length
        ? h('ul', { class: 'attempts' }, ...hist.slice(0, 12).map((x) => h('li', { class: 'attempt is-ok' }, h('span', { class: 'attempt__tag' }, x.status.replace('_', ' ')), h('ul', {}, h('li', {}, x.title), h('li', { class: 'muted' }, `${new Date(x.savedAt).toLocaleString()} · ${x.destination} · ${x.compileAttempts} attempt(s)${x.simulated ? ' · SIMULATED' : ''}${x.airgapped ? ' · AIRGAP' : ''}`)))))
        : h('p', { class: 'empty' }, 'No verified runs saved yet. Use SAVE after a verified run.'),
    );
  }
}
