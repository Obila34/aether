/** Persistent header: active-mode highlighting and the live Hybrid Inference Status Pill. */

import type { AetherRuntime } from '../firebase/runtime';
import { telemetryStore, type TelemetryState } from '../firebase/telemetry';
import { $, $$ } from './util/dom';
import { fmtMs, sourceLabel } from './util/format';

export type Route = 'story' | 'workbench' | 'telemetry' | 'audit';

export function setActiveMode(route: Route): void {
  for (const a of $$<HTMLAnchorElement>('.mode')) {
    if (a.dataset.mode === route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

const RUNNING: ReadonlySet<string> = new Set(['LOCAL_COMPILE', 'DETERMINISTIC_GATE', 'LOCAL_REPAIR', 'CLOUD_SYNTHESIS']);

export function pillState(st: TelemetryState, rt: AetherRuntime | null): { state: string; text: string } {
  if (RUNNING.has(st.stage)) return { state: 'busy', text: `${st.stage.replace('_', ' ')}…` };
  if (st.airgap) return { state: 'airgap', text: 'AIRGAP · LOCAL ONLY' };
  if (!st.capability || !rt) return { state: 'idle', text: 'PROBING DEVICE…' };
  if (st.inferenceSource && st.lastLatencyMs !== null && st.lastResult?.runId === st.runId) {
    const sim = rt.simulation && st.inferenceSource === 'on_device';
    return { state: st.inferenceSource === 'in_cloud' ? 'cloud' : sim ? 'sim' : 'ready', text: `${sourceLabel(st.inferenceSource)}${sim ? ' (SIM)' : ''} · ${fmtMs(st.lastLatencyMs)}` };
  }
  if (rt.simulation) return { state: 'sim', text: 'REPLAY COMPILER · SIM' };
  if (st.capability.ready) return { state: 'ready', text: rt.cloudAvailable ? 'HYBRID · NANO READY' : 'NANO READY · LOCAL' };
  return { state: 'idle', text: `NANO ${st.capability.availability.toUpperCase()}` };
}

export function bindStatusPill(getRuntime: () => AetherRuntime | null, onClick: () => void): void {
  const pill = $('#status-pill');
  const text = $('.pill__text', pill);
  const render = (st: TelemetryState): void => {
    const p = pillState(st, getRuntime());
    pill.dataset.state = p.state;
    text.textContent = p.text;
  };
  telemetryStore.subscribe(render);
  render(telemetryStore.getState());
  pill.addEventListener('click', onClick);
}
