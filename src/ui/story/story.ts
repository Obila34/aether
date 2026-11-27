/**
 * Surface 1 controller: one rAF loop maps scroll progress through the 640vh #story onto every
 * layer (frames, constellation, rocks, fog, HUD, hotspots, beats, glass card). The glass card
 * and HUD readouts show numbers from the real deterministic solver, not placeholders.
 */

import { normalizeReactionCompile } from '../../core/schema';
import { verifyNetwork } from '../../core/solver';
import type { VerificationReport } from '../../core/types';
import { HEXOKINASE_COMPILE, SCENARIOS } from '../../scenarios';
import { telemetryStore } from '../../firebase/telemetry';
import { countUp } from '../util/countUp';
import { $, $$, clamp, h, reducedMotion, s, smooth } from '../util/dom';
import { sourceLabel } from '../util/format';
import { sparkline } from '../util/sparkline';
import { FramePlayer, ImageSequenceSource, ProceduralSource } from './frames';
import { RockField } from './rocks';

export interface StoryOptions {
  onLaunch(source: HTMLElement, scenarioId: string | null): void;
}

/** Hotspot anchors (% of stage) chosen to stay clear of the beat copy (bottom-left) and glass card (right). */
const HOTSPOTS: Record<string, [number, number]> = {
  glycolysis: [44, 31],
  carbon: [61, 54],
  'atp-crash': [27, 21],
  cycle: [55, 17],
};

const BEATS = 5;

export class Story {
  private readonly stage = $('#stage');
  private readonly story = $('#story');
  private readonly player: FramePlayer;
  private readonly rocks: RockField;
  private readonly beats = $$<HTMLElement>('.beat');
  private readonly hotspots: HTMLButtonElement[] = [];
  private readonly hud: Record<string, HTMLElement>;
  private readonly edges: SVGPathElement[] = [];
  private readonly report: VerificationReport;
  private raf = 0;
  private last = performance.now();
  private lastScroll = -1;
  private cardShown = false;
  private active = true;

  constructor(private readonly opts: StoryOptions) {
    const canvas = $<HTMLCanvasElement>('#frames');
    this.player = new FramePlayer(canvas, new ProceduralSource());
    void ImageSequenceSource.tryLoad().then((seq) => seq && this.player.setSource(seq));
    // Warm the cache for the opening frames.
    for (let i = 0; i < 6; i++) void this.player.fetch(i);

    this.rocks = new RockField($('#rocks'));
    this.hud = Object.fromEntries($$<HTMLElement>('[data-hud]').map((el) => [el.dataset.hud!, el]));

    const n = normalizeReactionCompile(HEXOKINASE_COMPILE, 'story');
    if (!n.ok) throw new Error('story network invalid');
    this.report = verifyNetwork(n.network);

    this.buildHotspots();
    this.buildConstellation();
    this.bindFeatures();
    this.bindCards();

    window.addEventListener('resize', () => this.player.resize(), { passive: true });
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    cancelAnimationFrame(this.raf);
    if (on) {
      this.player.resize();
      this.lastScroll = -1;
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.loop);
    }
  }

  // ───────────────────────────── Build ─────────────────────────────

  private buildHotspots(): void {
    const root = $('#hotspots');
    for (const sc of SCENARIOS) {
      const [x, y] = HOTSPOTS[sc.id]!;
      const btn = h(
        'button',
        { type: 'button', class: 'hotspot', style: `--x:${x}%;--y:${y}%`, 'data-scenario': sc.id, 'aria-label': `Open ${sc.label} in the workbench` },
        h('span', { class: 'hotspot__dot' }),
        h('span', { class: 'hotspot__label' }, h('span', { class: 'hotspot__k' }, sc.kicker), h('span', { class: 'hotspot__t' }, sc.label)),
      );
      btn.addEventListener('click', () => this.opts.onLaunch(btn.querySelector('.hotspot__dot') as HTMLElement, sc.id));
      root.append(btn);
      this.hotspots.push(btn);
    }
  }

  private buildConstellation(): void {
    const svg = $<SVGSVGElement>('#constellation');
    const species: Record<string, [number, number, string, string]> = {
      glc: [640, 250, 'GLC', 'C6H12O6'],
      atp: [930, 150, 'ATP', 'C10H12N5O13P3⁴⁻'],
      adp: [1150, 300, 'ADP', 'C10H12N5O10P2³⁻'],
      g6p: [880, 470, 'G6P', 'C6H11O9P²⁻'],
      f6p: [1110, 590, 'F6P', 'C6H11O9P²⁻'],
      h: [700, 470, 'H⁺', 'charge +1'],
      dg2: [520, 390, '2-DG', 'inhibitor'],
    };
    const reactions: Record<string, [number, number, string]> = {
      HK: [790, 340, 'HK'],
      ATPsyn: [1060, 200, 'ATPsyn'],
      PGI: [990, 540, 'PGI'],
      GLCt: [520, 170, 'IN'],
      F6Pex: [1270, 650, 'OUT'],
    };
    const links: Array<[string, string, boolean?]> = [
      ['GLCt', 'glc'],
      ['glc', 'HK'],
      ['atp', 'HK'],
      ['HK', 'g6p'],
      ['HK', 'adp'],
      ['HK', 'h'],
      ['dg2', 'HK', true],
      ['adp', 'ATPsyn'],
      ['ATPsyn', 'atp'],
      ['g6p', 'PGI'],
      ['PGI', 'f6p'],
      ['f6p', 'F6Pex'],
    ];
    const pos = (id: string): [number, number] => {
      const p = species[id] ?? reactions[id]!;
      return [p[0], p[1]];
    };
    const g = s('g');
    for (const [a, b, dashed] of links) {
      const [x1, y1] = pos(a);
      const [x2, y2] = pos(b);
      const mx = (x1 + x2) / 2 + (y2 - y1) * 0.12;
      const my = (y1 + y2) / 2 - (x2 - x1) * 0.12;
      const path = s('path', { class: 'edge', d: `M${x1},${y1}Q${mx},${my} ${x2},${y2}`, pathLength: 1, ...(dashed ? { 'stroke-opacity': 0.9 } : {}) });
      if (dashed) path.style.stroke = '#e7ebe8';
      g.append(path);
      this.edges.push(path);
    }
    for (const [id, [x, y, label]] of Object.entries(reactions)) {
      g.append(
        s('g', { class: 'node node--rxn', transform: `translate(${x},${y})` }, s('rect', { x: -7, y: -7, width: 14, height: 14, transform: 'rotate(45)', fill: '#c6f35c' }), s('text', { x: 14, y: -10, class: 'sub' }, label)),
      );
      void id;
    }
    for (const [, [x, y, label, sub]] of Object.entries(species)) {
      g.append(s('g', { class: 'node', transform: `translate(${x},${y})` }, s('circle', { r: 9 }), s('text', { x: 16, y: 5 }, label), s('text', { x: 16, y: 21, class: 'sub' }, sub)));
    }
    svg.append(g);
  }

  private bindFeatures(): void {
    for (const row of $$<HTMLButtonElement>('.feature__row')) {
      row.addEventListener('click', () => {
        const open = row.getAttribute('aria-expanded') === 'true';
        for (const r of $$<HTMLButtonElement>('.feature__row')) r.setAttribute('aria-expanded', 'false');
        row.setAttribute('aria-expanded', String(!open));
      });
    }
    $$<HTMLButtonElement>('.feature__row')[0]?.setAttribute('aria-expanded', 'true');
  }

  private bindCards(): void {
    for (const card of $$<HTMLButtonElement>('#solution-cards .card')) {
      card.addEventListener('click', () => this.opts.onLaunch(card, card.dataset.scenario ?? null));
    }
  }

  // ───────────────────────────── Frame loop ─────────────────────────────

  private loop(now: number): void {
    this.raf = requestAnimationFrame(this.loop);
    const dt = (now - this.last) / 1000;
    this.last = now;
    const top = this.story.offsetTop;
    const range = this.story.offsetHeight - window.innerHeight;
    const y = window.scrollY;
    const p = clamp((y - top) / Math.max(1, range));
    const scrolled = y !== this.lastScroll;
    this.lastScroll = y;

    this.player.seek(p);
    this.player.tick(now);
    // Brighter footage → denser ink scrim (luminance measured offline per frame).
    const luma = this.player.luma;
    this.stage.style.setProperty('--scrim', (luma === undefined ? 0.35 : clamp((luma - 0.4) * 2.6, 0.2, 0.78)).toFixed(3));
    this.rocks.update(p, dt, reducedMotion());
    document.body.classList.toggle('past-story', y > top + range + window.innerHeight * 0.55);

    if (!scrolled) {
      this.updateHud(p);
      return;
    }
    this.apply(p);
  }

  private apply(p: number): void {
    const st = this.stage.style;
    st.setProperty('--p', p.toFixed(4));
    st.setProperty('--cross-rot', `${(p * 90).toFixed(2)}deg`);
    st.setProperty('--fog', (0.55 + 0.45 * smooth(0.6, 1, p)).toFixed(3));

    // Beats: each owns a fifth of the timeline with short crossfades.
    this.beats.forEach((el, i) => {
      const a = i / BEATS;
      const b = (i + 1) / BEATS;
      const fadeIn = i === 0 ? 1 : smooth(a - 0.01, a + 0.035, p);
      const fadeOut = i === BEATS - 1 ? 1 : 1 - smooth(b - 0.035, b + 0.01, p);
      const o = fadeIn * fadeOut;
      el.style.opacity = o.toFixed(3);
      el.style.transform = `translate3d(0, ${((1 - fadeIn) * 28 - (1 - fadeOut) * 28).toFixed(1)}px, 0)`;
      el.setAttribute('aria-hidden', String(o < 0.5));
    });

    // Constellation: in during beats 2–3, drawn edge by edge.
    const cOn = smooth(0.18, 0.25, p) * (1 - smooth(0.58, 0.65, p));
    st.setProperty('--constellation', cOn.toFixed(3));
    const draw = smooth(0.21, 0.48, p);
    this.edges.forEach((e, i) => {
      const local = clamp(draw * this.edges.length - i * 0.6);
      e.style.strokeDasharray = '1';
      e.style.strokeDashoffset = (1 - local).toFixed(3);
    });

    // Glass card: beats 3–4.
    const card = smooth(0.4, 0.46, p) * (1 - smooth(0.82, 0.88, p));
    st.setProperty('--card', card.toFixed(3));
    if (card > 0.5 && !this.cardShown) this.showCard();
    if (card < 0.05 && this.cardShown) this.cardShown = false;

    // Hotspots: beat 1 and beats 4–5 (the constellation owns the stage in between).
    const hs = Math.max(smooth(0.04, 0.08, p) * (1 - smooth(0.17, 0.2, p)), smooth(0.62, 0.66, p) * (1 - smooth(0.94, 0.98, p)));
    this.hotspots.forEach((b, i) => {
      const o = clamp(hs * 1.4 - i * 0.08);
      b.style.setProperty('--hs-opacity', o.toFixed(3));
      b.style.setProperty('--hs-scale', (0.85 + 0.15 * o).toFixed(3));
      b.dataset.hidden = String(o < 0.2);
      b.tabIndex = o < 0.2 ? -1 : 0;
    });

    this.updateHud(p);
  }

  private updateHud(p: number): void {
    const beat = Math.min(BEATS, Math.floor(p * BEATS) + 1);
    this.hud.beat!.textContent = `BEAT ${String(beat).padStart(2, '0')}/${String(BEATS).padStart(2, '0')}`;
    this.hud.frame!.textContent = `FRAME ${String(this.player.frameIndex).padStart(3, '0')}/${this.player.count} · 24FPS`;
    const masses = Object.values(this.report.audit.massResiduals).filter((m): m is number => m !== null);
    const worst = masses.reduce((a, m) => Math.max(a, Math.abs(m)), 0);
    this.hud.delta!.textContent = `Σ νᵢMᵢ = ${worst.toFixed(3)} Da · ${this.report.isValid ? 'GATE PASS' : 'GATE FAIL'}`;
    const t = telemetryStore.getState();
    this.hud.source!.textContent = t.inferenceSource
      ? `SOURCE · ${sourceLabel(t.inferenceSource)} · ${Math.round(t.lastLatencyMs ?? 0)} MS`
      : `NANO · ${(t.capability?.availability ?? 'probing').toUpperCase()}${t.airgap ? ' · AIRGAP' : ''}`;
  }

  private showCard(): void {
    this.cardShown = true;
    const tr = this.report.trajectory!;
    const iGlc = tr.variables.indexOf('glc');
    const maxDelta = Math.max(0, ...Object.values(this.report.audit.elementResiduals).flatMap((r) => Object.values(r).map(Math.abs)));
    const values: Record<string, number> = {
      'MAX |Δ| ATOMS': maxDelta,
      SPECIES: tr.variables.length,
      REACTIONS: this.report.audit.reactionOrder.length,
      'MOIETY DRIFT': (tr.steadyState?.moietyDrift ?? 0) * 1e9,
    };
    for (const wrap of $$<HTMLElement>('.glass-card__metrics > div')) {
      const label = wrap.querySelector('dt')!.textContent!.trim();
      const dd = wrap.querySelector('dd') as HTMLElement;
      countUp(dd, values[label] ?? Number(dd.dataset.count), { decimals: Number(dd.dataset.decimals ?? 0), suffix: dd.dataset.suffix ?? '', from: 0 });
    }
    sparkline($<SVGSVGElement>('#glass-spark'), tr.y.map((row) => row[iGlc]!), { stroke: '#c6f35c', area: true, duration: 1600, min: 0 });
    const ss = tr.steadyState;
    $('#glass-ss').textContent = ss?.timeToSteady !== null && ss?.timeToSteady !== undefined ? `steady @ ${ss.timeToSteady.toFixed(1)} min · ${ss.stability}` : `t_end ${tr.t.at(-1)} min`;
  }
}
