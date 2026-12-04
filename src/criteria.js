// The leaderboard's second chart: how often each model wins when a pair is
// judged on one criterion at a time (worker/criteria.js). One spoke per
// criterion, one outline per model, the further out the more often it won.
// The same figures sit in a table under it, for exact numbers and for
// readers who can't use the chart.

import { api, count } from './api.js';

const SVG = 'http://www.w3.org/2000/svg';
const REFRESH_MS = 30000;
const SHOWN_AT_FIRST = 5;
// One hue per model, picked to stay apart on black; the beam's own blue first.
const HUES = ['#a9c8ff', '#7fe0a6', '#ffd27a', '#ff9d8a', '#c7a6ff', '#6fd6e8', '#f2a6d8', '#d6e37a'];

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const svg = (tag, attrs = {}, text) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
};

const percent = (rate) => `${Math.round(rate * 100)}%`;
const round = (n) => Math.round(n * 10) / 10;

/** Share of judgments won, an even one counting as half. */
const winRate = ({ judgments, wins, ties }) => (wins + ties / 2) / judgments;

/**
 * What to draw from /api/criteria's answer: the models with enough judgments
 * on some criterion, each with its win rate per criterion (null where it has
 * too few), and the criteria at least one of them can be placed on.
 */
export function shape(data) {
  const rateOf = (model, id) => {
    const record = model.criteria[id];
    return record && record.judgments >= data.showFrom ? winRate(record) : null;
  };
  const models = data.models
    .map((model, i) => ({ ...model, hue: HUES[i % HUES.length], rates: Object.fromEntries(data.criteria.map((c) => [c.id, rateOf(model, c.id)])) }))
    .filter((model) => Object.values(model.rates).some((rate) => rate !== null));
  const axes = data.criteria.filter((c) => models.some((m) => m.rates[c.id] !== null));
  return { models, axes };
}

/** The win rates the chart spans, widened to whole tenths and always holding 50%. */
export function span(rates) {
  let lo = Math.min(0.5, ...rates);
  let hi = Math.max(0.5, ...rates);
  lo = Math.max(0, Math.floor((lo - 0.03) * 10) / 10);
  hi = Math.min(1, Math.ceil((hi + 0.03) * 10) / 10);
  while (hi - lo < 0.29) {
    lo = Math.max(0, round(lo - 0.1));
    hi = Math.min(1, round(hi + 0.1));
  }
  const step = hi - lo > 0.61 ? 0.2 : 0.1;
  const rings = [];
  for (let r = lo; r <= hi + 1e-9; r += step) rings.push(Math.round(r * 100) / 100);
  if (!rings.includes(0.5)) rings.push(0.5);
  return { lo, hi, rings: rings.sort((a, b) => a - b) };
}

export function mountCriteria() {
  const main = document.querySelector('main.board');
  const views = document.getElementById('views');
  const figure = document.getElementById('crit');
  if (!main || !views || !figure) return;
  const sub = document.getElementById('crit-sub');
  const legend = document.getElementById('crit-legend');
  const plot = document.getElementById('crit-plot');
  const table = document.getElementById('crit-table');
  const empty = document.getElementById('crit-empty');

  let data = null;
  let drawn = null; // shape(data)
  let shown = null; // ids of the models drawn; null until the first answer
  let lit = null; // the model being pointed at
  let answer = '';

  const viewing = () => main.dataset.view === 'criteria';

  function setView(view, { keep = true } = {}) {
    if (view === 'criteria') main.dataset.view = 'criteria';
    else delete main.dataset.view;
    for (const radio of views.querySelectorAll('input')) radio.checked = radio.value === (viewing() ? 'criteria' : 'rating');
    if (keep) history.replaceState(null, '', viewing() ? '#criteria' : location.pathname + location.search);
    if (viewing()) refresh();
  }

  /* The chart ---------------------------------------------------------------- */

  function drawPlot(models, axes) {
    const width = Math.min(plot.clientWidth || 640, 760);
    const narrow = width < 560;
    const room = narrow ? 76 : 132; // for the criteria's names, each side
    const radius = Math.max(64, Math.min((width - 2 * room) / 2, 250));
    const cx = width / 2;
    const cy = radius + 40;
    const height = 2 * radius + 80;
    const { lo, hi, rings } = span(models.flatMap((m) => axes.map((a) => m.rates[a.id]).filter((r) => r !== null)));
    // The lowest rate still stands off the centre, so outlines don't collapse into it.
    const reach = (rate) => radius * (0.14 + 0.86 * ((rate - lo) / (hi - lo)));
    const angle = (i) => (i / axes.length) * 2 * Math.PI - Math.PI / 2;
    const at = (i, r) => [round(cx + Math.cos(angle(i)) * r), round(cy + Math.sin(angle(i)) * r)];
    const outline = (r) => axes.map((_, i) => at(i, r).join(',')).join(' ');

    const root = svg('svg', { class: 'crit-svg', viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': 'Win rate by criterion, one outline per model. The table below has the same figures.' });

    const grid = svg('g', { class: 'crit-grid' });
    for (const ring of rings) grid.append(svg('polygon', { points: outline(reach(ring)), class: ring === 0.5 ? 'crit-ring is-even' : 'crit-ring' }));
    axes.forEach((_, i) => {
      const [x, y] = at(i, radius);
      grid.append(svg('line', { x1: cx, y1: cy, x2: x, y2: y, class: 'crit-spoke' }));
    });
    // The scale, up the first spoke.
    for (const ring of rings) {
      if (rings.length > 5 && ring !== 0.5 && Math.round(ring * 10) % 2) continue;
      grid.append(svg('text', { x: cx + 6, y: round(cy - reach(ring) - 3), class: ring === 0.5 ? 'crit-scale is-even' : 'crit-scale' }, ring === 0.5 ? '50%: even' : percent(ring)));
    }
    root.append(grid);

    axes.forEach((axis, i) => {
      const [x, y] = at(i, radius + (narrow ? 12 : 16));
      const cos = Math.cos(angle(i));
      const sin = Math.sin(angle(i));
      const label = svg('text', {
        x, y: round(y + (sin > 0.3 ? 12 : sin < -0.3 ? -2 : 4)),
        'text-anchor': Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end',
        class: 'crit-axis',
      }, axis.short);
      label.append(svg('title', {}, `${axis.name}: ${axis.hint}`));
      root.append(label);
    });

    for (const model of models) {
      const group = svg('g', { class: 'crit-series', 'data-id': model.id });
      // Through the style object, not a style attribute: the page's content policy refuses those.
      group.style.setProperty('--c', model.hue);
      const points = axes.map((axis, i) => (model.rates[axis.id] === null ? null : at(i, reach(model.rates[axis.id]))));
      if (points.every(Boolean)) group.append(svg('polygon', { points: points.map((p) => p.join(',')).join(' '), class: 'crit-fill' }));
      // An outline has a gap where the model has too few judgments to place.
      let d = '';
      points.forEach((point, i) => {
        const next = points[(i + 1) % points.length];
        if (point && next) d += `M${point.join(' ')}L${next.join(' ')}`;
      });
      if (d) group.append(svg('path', { d, class: 'crit-line' }));
      points.forEach((point, i) => {
        if (!point) return;
        const dot = svg('circle', { cx: point[0], cy: point[1], r: 3.5, class: 'crit-dot' });
        const record = model.criteria[axes[i].id];
        dot.append(svg('title', {}, `${model.name}, ${axes[i].name}: won ${percent(model.rates[axes[i].id])} of ${count(record.judgments)} judgments`));
        group.append(dot);
      });
      root.append(group);
    }
    plot.replaceChildren(root);
  }

  /* The table ---------------------------------------------------------------- */

  function drawTable(models, axes) {
    const head = el('tr');
    const corner = el('th', '', 'Criterion');
    corner.scope = 'col';
    head.append(corner);
    for (const model of models) {
      const th = el('th', 'crit-col');
      th.scope = 'col';
      th.dataset.id = model.id;
      th.style.setProperty('--c', model.hue);
      th.append(el('i', 'crit-swatch'), el('span', '', model.name));
      head.append(th);
    }
    const thead = el('thead');
    thead.append(head);
    const tbody = el('tbody');
    for (const axis of axes) {
      const tr = el('tr');
      const th = el('th', 'crit-row');
      th.scope = 'row';
      th.append(el('span', 'crit-row-name', axis.name), el('span', 'crit-row-hint', axis.hint));
      tr.append(th);
      const best = Math.max(...models.map((m) => m.rates[axis.id] ?? -1));
      for (const model of models) {
        const rate = model.rates[axis.id];
        const td = el('td', 'crit-cell');
        td.dataset.id = model.id;
        if (rate === null) {
          td.append(el('span', 'crit-none', 'Too few'));
        } else {
          if (rate === best && models.length > 1) td.classList.add('is-best');
          td.append(el('span', 'crit-rate', percent(rate)), el('span', 'crit-n', `of ${count(model.criteria[axis.id].judgments)}`));
        }
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.replaceChildren(thead, tbody);
  }

  /* The models to draw --------------------------------------------------------- */

  function drawLegend(models) {
    legend.replaceChildren(
      ...models.map((model) => {
        const button = el('button', 'crit-model');
        button.type = 'button';
        button.dataset.id = model.id;
        button.style.setProperty('--c', model.hue);
        button.setAttribute('aria-pressed', String(shown.has(model.id)));
        button.append(el('i', 'crit-swatch'), el('span', '', model.name));
        return button;
      }),
    );
  }

  function light(id) {
    lit = id;
    figure.classList.toggle('has-lit', Boolean(id));
    for (const node of figure.querySelectorAll('[data-id]')) node.classList.toggle('is-lit', node.dataset.id === id);
    // The one pointed at is drawn over the rest.
    const series = id && plot.querySelector(`.crit-series[data-id="${CSS.escape(id)}"]`);
    if (series) series.parentNode.append(series);
  }

  function draw() {
    if (!data || data.locked) {
      // Closed with the leaderboard: back to the chart that says so.
      figure.hidden = true;
      if (viewing()) setView('rating', { keep: false });
      return;
    }
    figure.hidden = false;
    drawn = shape(data);
    const { models, axes } = drawn;
    const enough = models.length > 0 && axes.length >= 3;
    empty.hidden = enough;
    for (const part of [legend, plot, table.parentNode]) part.hidden = !enough;
    sub.textContent = enough
      ? `How often each model’s SVG was called the better one on each criterion, an even call counting as half. From ${count(data.judgments)} judgments by voters; a model is placed on a criterion once it has ${data.showFrom} there.`
      : '';
    if (!enough) {
      document.getElementById('crit-empty-count').textContent =
        `${count(data.judgments)} ${data.judgments === 1 ? 'judgment' : 'judgments'} so far. A model is placed on a criterion once it has ${data.showFrom} there, and the chart opens with three criteria.`;
      return;
    }
    const ids = new Set(models.map((m) => m.id));
    if (!shown) shown = new Set(models.filter((m) => !m.provisional).slice(0, SHOWN_AT_FIRST).map((m) => m.id));
    for (const id of shown) if (!ids.has(id)) shown.delete(id);
    if (!shown.size) shown.add(models[0].id);
    const picked = models.filter((m) => shown.has(m.id));
    drawLegend(models);
    drawPlot(picked, axes);
    drawTable(picked, axes);
    light(lit && shown.has(lit) ? lit : null);
  }

  async function refresh() {
    let next;
    try {
      next = await api('/api/criteria');
    } catch {
      return; // the next round will ask again
    }
    const key = JSON.stringify(next);
    if (key === answer) return;
    answer = key;
    data = next;
    draw();
  }

  /* Wiring --------------------------------------------------------------------- */

  views.addEventListener('change', (event) => setView(event.target.value));
  legend.addEventListener('click', (event) => {
    const button = event.target.closest('.crit-model');
    if (!button) return;
    const id = button.dataset.id;
    if (shown.has(id)) {
      if (shown.size > 1) shown.delete(id);
    } else shown.add(id);
    draw();
  });
  const idOf = (target) => target.closest?.('[data-id]')?.dataset.id ?? null;
  figure.addEventListener('pointerover', (event) => {
    const id = idOf(event.target);
    if (id !== lit && (!id || shown?.has(id))) light(id);
  });
  figure.addEventListener('pointerleave', () => light(null));
  figure.addEventListener('focusin', (event) => {
    const id = idOf(event.target);
    if (id && shown?.has(id)) light(id);
  });
  figure.addEventListener('focusout', () => light(null));

  let resizing = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(resizing);
    resizing = requestAnimationFrame(() => viewing() && drawn && draw());
  }).observe(plot);

  if (location.hash === '#criteria') setView('criteria', { keep: false });
  setInterval(() => {
    if (viewing() && document.visibilityState === 'visible') refresh();
  }, REFRESH_MS);
}
