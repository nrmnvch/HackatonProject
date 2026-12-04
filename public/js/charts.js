// Dependency-free SVG charts. Colours come from semantic CSS tokens
// (physical / reserved / available ...) defined in styles.css, bars are
// at most 24px thick and start at zero, gridlines are 1px solid hairlines,
// parts of a whole are a stacked horizontal bar (never a pie or donut), and
// text is never drawn in a data colour. Every chart receives real API data;
// with no data it renders an explicit empty state.
import { esc, emptyState, fmt } from './core.js';
import { t, locale } from './i18n.js';

const v = (name) => `var(--${name})`;
export const COLORS = {
  physical: v('chart-physical'),
  reserved: v('chart-reserved'),
  available: v('chart-available'),
  rejected: v('chart-rejected'),
  fulfilled: v('chart-fulfilled'),
  released: v('chart-released'),
  adjust: v('chart-adjust'),
  series: [v('chart-1'), v('chart-2'), v('chart-3'), v('chart-4'), v('chart-5'), v('chart-6')],
};
export const STATUS_COLORS = {
  RESERVED: v('chart-reserved'),
  PARTIALLY_FULFILLED: v('info'),
  FULFILLED: v('chart-fulfilled'),
  CANCELLED: v('chart-released'),
  REJECTED: v('chart-rejected'),
  DRAFT: v('surface-3'),
};

const niceMax = (n) => {
  if (n <= 5) return Math.max(1, Math.ceil(n));
  const p = 10 ** Math.floor(Math.log10(n));
  return Math.ceil(n / p) * p;
};

export const legend = (items) =>
  `<ul class="legend">${items.map((s) => `<li><i style="background:${s.color}"></i>${esc(s.label)}</li>`).join('')}</ul>`;

/** Grouped (or stacked) vertical bars: categories × series. */
export function barChart({ categories, series, height = 220, stacked = false }) {
  if (!categories.length) return emptyState(t('common.noData'), 'chart');
  const W = 640;
  const H = height;
  const pad = { l: 36, r: 8, t: 14, b: 30 };
  const totals = categories.map((_, i) => (stacked ? series.reduce((s, x) => s + (x.values[i] || 0), 0) : Math.max(...series.map((x) => x.values[i] || 0))));
  const max = niceMax(Math.max(1, ...totals));
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const band = iw / categories.length;
  const bw = stacked ? Math.min(24, band * 0.5) : Math.min(24, (band * 0.7) / series.length);
  const gap = stacked ? 0 : 3;
  const y = (n) => pad.t + ih - (n / max) * ih;
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const n = (max / 4) * k;
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(n)}" y2="${y(n)}" class="gridline${k === 0 ? ' base' : ''}"/><text x="${pad.l - 8}" y="${y(n) + 4}" class="axis" text-anchor="end">${fmt.num(Math.round(n * 10) / 10)}</text>`;
  }
  categories.forEach((c, i) => {
    const cx = pad.l + band * i + band / 2;
    if (stacked) {
      let acc = 0;
      series.forEach((s) => {
        const n = s.values[i] || 0;
        if (n > 0) g += `<rect x="${cx - bw / 2}" y="${y(acc + n)}" width="${bw}" height="${y(acc) - y(acc + n)}" style="fill:${s.color}"><title>${esc(`${c}, ${s.label}: ${n}`)}</title></rect>`;
        acc += n;
      });
    } else {
      const groupW = series.length * bw + (series.length - 1) * gap;
      series.forEach((s, j) => {
        const n = s.values[i] || 0;
        const x = cx - groupW / 2 + j * (bw + gap);
        g += `<rect x="${x}" y="${y(n)}" width="${bw}" height="${Math.max(0, y(0) - y(n))}" rx="${Math.min(3, bw / 4)}" style="fill:${s.color}"><title>${esc(`${c}, ${s.label}: ${n}`)}</title></rect>`;
        if (series.length <= 3) g += `<text x="${x + bw / 2}" y="${y(n) - 5}" class="val" text-anchor="middle">${n}</text>`;
      });
    }
    g += `<text x="${cx}" y="${H - 10}" class="axis" text-anchor="middle">${esc(c)}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.label).join(', '))}">${g}</svg>${legend(series)}`;
}

/** Horizontal bars for rankings. rows: [{ label, value, note }] */
export function hBars(rows, { color = COLORS.physical, unit = '' } = {}) {
  if (!rows.length) return emptyState(t('common.noData'), 'chart');
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hbars">${rows
    .map(
      (r) => `<div class="hbar"><span class="hbar-label">${esc(r.label)}</span>
      <span class="hbar-track"><span class="hbar-fill" style="transform:scaleX(${r.value / max});background:${r.color || color}"></span></span>
      <span class="hbar-val">${fmt.num(r.value)}${unit ? ` ${esc(unit)}` : ''}${r.note ? ` <span class="muted small">${esc(r.note)}</span>` : ''}</span></div>`,
    )
    .join('')}</div>`;
}

/**
 * Parts of a whole: one stacked horizontal bar plus a value table.
 * (Replaces the donut chart, which Hallmark does not allow.)
 */
export function shareBar(slices, { caption } = {}) {
  const data = slices.filter((s) => s.value > 0);
  const total = data.reduce((s, x) => s + x.value, 0);
  if (!total) return emptyState(t('common.noData'), 'chart');
  return `<figure class="share">
    <div class="share-bar" role="img" aria-label="${esc(caption ?? '')}">${data
      .map((s) => `<span style="flex:${s.value};background:${s.color}" title="${esc(`${s.label}: ${s.value}`)}"></span>`)
      .join('')}</div>
    <table class="share-table"><tbody>${data
      .map(
        (s) => `<tr><td><i class="swatch" style="background:${s.color}"></i>${esc(s.label)}</td><td class="num">${fmt.num(s.value)}</td><td class="num muted">${Math.round((s.value / total) * 100)}%</td></tr>`,
      )
      .join('')}
      <tr class="total-row"><td>${esc(caption ?? t('common.total'))}</td><td class="num">${fmt.num(total)}</td><td class="num muted">100%</td></tr></tbody></table>
  </figure>`;
}

/** Step line chart over time. series: [{ label, color, points: [{ t: ms, y }] }] */
export function lineChart(series, { height = 220 } = {}) {
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return emptyState(t('common.noData'), 'chart');
  const W = 640;
  const H = height;
  const pad = { l: 36, r: 10, t: 12, b: 30 };
  const t0 = Math.min(...all.map((p) => p.t));
  let t1 = Math.max(...all.map((p) => p.t));
  if (t1 === t0) t1 = t0 + 1000;
  const max = niceMax(Math.max(1, ...all.map((p) => p.y)));
  const x = (tt) => pad.l + ((tt - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const y = (n) => pad.t + (H - pad.t - pad.b) - (n / max) * (H - pad.t - pad.b);
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const n = (max / 4) * k;
    g += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(n)}" y2="${y(n)}" class="gridline"/><text x="${pad.l - 8}" y="${y(n) + 4}" class="axis" text-anchor="end">${fmt.num(Math.round(n * 10) / 10)}</text>`;
  }
  const span = t1 - t0;
  const tick = (tt) =>
    new Date(tt).toLocaleString(locale(), span > 2 * 86400e3 ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', ...(span < 600e3 ? { second: '2-digit' } : {}) });
  for (let k = 0; k <= 4; k++) {
    const tt = t0 + (span / 4) * k;
    g += `<text x="${x(tt)}" y="${H - 8}" class="axis" text-anchor="${k === 0 ? 'start' : k === 4 ? 'end' : 'middle'}">${esc(tick(tt))}</text>`;
  }
  for (const s of series) {
    if (!s.points.length) continue;
    let d = `M ${x(s.points[0].t)} ${y(s.points[0].y)}`;
    for (let i = 1; i < s.points.length; i++) d += ` H ${x(s.points[i].t)} V ${y(s.points[i].y)}`;
    d += ` H ${x(t1)}`;
    g += `<path d="${d}" fill="none" style="stroke:${s.color}" stroke-width="2"/>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${g}</svg>${legend(series)}`;
}
