/**
 * Concentration-vs-time line chart (SVG). Follows the dataviz method:
 * one y-axis; 2px lines; fixed categorical slot order by variable (never by rank);
 * legend always for ≥2 series; direct end labels only when ≤4 series;
 * crosshair + tooltip on hover; a table view for the sub-3:1-contrast hues.
 */

import { h, s } from '../util/dom';
import { fmtNum } from '../util/format';

export const SERIES = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8'];
export const MAX_SERIES = SERIES.length;
export const seriesColor = (i: number): string => `var(${SERIES[i % SERIES.length]})`;

export interface ChartData {
  t: number[];
  series: Array<{ id: string; label: string; values: number[] }>;
  xLabel: string;
  yLabel: string;
}

function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min || 1;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => span / st <= count) ?? mag * 10;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}

export function renderChart(root: HTMLElement, data: ChartData, opts: { height?: number } = {}): () => void {
  root.replaceChildren();
  root.classList.add('chart');
  const series = data.series.slice(0, MAX_SERIES);
  const folded = data.series.length - series.length;

  if (series.length >= 2) {
    root.append(
      h(
        'ul',
        { class: 'legend', 'aria-label': 'Series' },
        ...series.map((sr, i) => h('li', {}, h('span', { class: 'swatch', style: `background:${seriesColor(i)}` }), sr.label)),
        folded > 0 ? h('li', { class: 'muted' }, `+${folded} more in table`) : null,
      ),
    );
  }

  const tip = h('div', { class: 'chart__tip', role: 'presentation' });
  const host = h('div', { style: 'position:relative' });
  root.append(host);
  host.append(tip);

  let svg: SVGSVGElement | null = null;
  const draw = (): void => {
    const W = Math.max(280, host.clientWidth || root.clientWidth || 640);
    const H = opts.height ?? 320;
    const directLabels = series.length <= 4 && W > 480;
    const m = { l: 52, r: directLabels ? 64 : 14, t: 10, b: 38 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const t0 = data.t[0] ?? 0;
    const t1 = data.t.at(-1) ?? 1;
    let yMax = 0;
    for (const sr of series) for (const v of sr.values) yMax = Math.max(yMax, v);
    const yTicks = niceTicks(0, yMax || 1);
    const yTop = yTicks.at(-1) ?? 1;
    const xTicks = niceTicks(t0, t1, Math.max(3, Math.floor(iw / 90)));
    const X = (t: number) => m.l + ((t - t0) / (t1 - t0 || 1)) * iw;
    const Y = (v: number) => m.t + ih - (v / (yTop || 1)) * ih;

    svg?.remove();
    svg = s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `${data.yLabel} over ${data.xLabel}` });
    const grid = s('g', { class: 'grid' });
    const axis = s('g', { class: 'axis' });
    for (const v of yTicks) {
      grid.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }));
      axis.append(s('text', { x: m.l - 8, y: Y(v) + 3.5, 'text-anchor': 'end' }, fmtNum(v, 2)));
    }
    for (const v of xTicks) axis.append(s('text', { x: X(v), y: H - m.b + 18, 'text-anchor': 'middle' }, fmtNum(v, 2)));
    axis.append(s('text', { x: m.l + iw / 2, y: H - 4, 'text-anchor': 'middle' }, data.xLabel));
    axis.append(s('text', { x: 12, y: m.t + ih / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${m.t + ih / 2})` }, data.yLabel));
    svg.append(grid, axis);

    const g = s('g', { class: 'series' });
    const ends: Array<{ y: number; label: string; i: number }> = [];
    series.forEach((sr, i) => {
      const d = sr.values.map((v, k) => `${k ? 'L' : 'M'}${X(data.t[k]!).toFixed(1)},${Y(v).toFixed(1)}`).join('');
      g.append(s('path', { d, style: `stroke:${seriesColor(i)}` }));
      ends.push({ y: Y(sr.values.at(-1) ?? 0), label: sr.label, i });
    });
    if (directLabels) {
      // De-collide end labels (min 13px apart).
      ends.sort((a, b) => a.y - b.y);
      for (let k = 1; k < ends.length; k++) if (ends[k]!.y - ends[k - 1]!.y < 13) ends[k]!.y = ends[k - 1]!.y + 13;
      for (const e of ends) g.append(s('text', { x: W - m.r + 8, y: e.y + 4 }, e.label));
    }
    svg.append(g);

    // Crosshair + tooltip
    const cross = s('g', { class: 'crosshair', style: 'display:none' });
    const vline = s('line', { y1: m.t, y2: m.t + ih });
    cross.append(vline);
    const dots = series.map((_, i) => s('circle', { r: 4, style: `fill:${seriesColor(i)}` }));
    cross.append(...dots);
    svg.append(cross);
    const hit = s('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent', style: 'cursor:crosshair' });
    svg.append(hit);
    const move = (clientX: number): void => {
      const r = svg!.getBoundingClientRect();
      const x = ((clientX - r.left) / r.width) * W;
      const tt = t0 + ((x - m.l) / iw) * (t1 - t0);
      let k = 0;
      let best = Infinity;
      data.t.forEach((tv, j) => {
        const dd = Math.abs(tv - tt);
        if (dd < best) {
          best = dd;
          k = j;
        }
      });
      const px = X(data.t[k]!);
      cross.setAttribute('style', '');
      vline.setAttribute('x1', String(px));
      vline.setAttribute('x2', String(px));
      series.forEach((sr, i) => {
        dots[i]!.setAttribute('cx', String(px));
        dots[i]!.setAttribute('cy', String(Y(sr.values[k]!)));
      });
      tip.replaceChildren(
        h('div', { class: 'muted', style: 'color:var(--on-dark-muted)' }, `t = ${fmtNum(data.t[k]!, 3)} ${data.xLabel.includes('min') ? '' : ''}`),
        ...series
          .map((sr, i) => ({ sr, i, v: sr.values[k]! }))
          .sort((a, b) => b.v - a.v)
          .map(({ sr, i, v }) => h('div', { class: 'row' }, h('span', {}, h('span', { class: 'swatch swatch--dot', style: `display:inline-block;margin-right:6px;background:${seriesColor(i)}` }), sr.label), h('span', {}, fmtNum(v, 4)))),
      );
      tip.classList.add('is-on');
      const pxScreen = (px / W) * r.width;
      const left = pxScreen + 14 + 170 > r.width ? pxScreen - 14 - tip.offsetWidth : pxScreen + 14;
      tip.style.transform = `translate(${Math.max(0, left)}px, ${m.t + 6}px)`;
    };
    hit.addEventListener('pointermove', (e) => move(e.clientX));
    hit.addEventListener('pointerleave', () => {
      cross.setAttribute('style', 'display:none');
      tip.classList.remove('is-on');
    });
    host.append(svg);
  };

  draw();
  const ro = new ResizeObserver(() => draw());
  ro.observe(host);
  return () => ro.disconnect();
}

/** Table view (accessibility relief + exact values). Downsamples to ≤ maxRows. */
export function renderTable(root: HTMLElement, data: ChartData, maxRows = 13): void {
  const n = data.t.length;
  const idx = n <= maxRows ? data.t.map((_, i) => i) : Array.from({ length: maxRows }, (_, k) => Math.round((k * (n - 1)) / (maxRows - 1)));
  root.replaceChildren(
    h(
      'div',
      { class: 'tbl-wrap' },
      h(
        'table',
        { class: 'tbl' },
        h('thead', {}, h('tr', {}, h('th', {}, data.xLabel), ...data.series.map((sr) => h('th', { class: 'num' }, sr.label)))),
        h('tbody', {}, ...idx.map((k) => h('tr', {}, h('td', {}, fmtNum(data.t[k]!, 3)), ...data.series.map((sr) => h('td', { class: 'num' }, fmtNum(sr.values[k]!, 4)))))),
      ),
    ),
  );
}
