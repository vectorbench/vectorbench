// The leaderboard's front chart: who's ahead, by how much, and how sure the
// votes are. One row per model on one rating scale: the dot is the
// Bradley-Terry rating, the beam its 95% interval. Models whose beams
// overlap share a rank and are bracketed together. Hovering, focusing or tapping a model opens its
// numbers and how often voters would be expected to prefer it over each of
// the others, from the same model that fits the ratings.

import { count } from './api.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const percent = (p) => `${Math.round(p * 100)}%`;

/** "A", "A and B", "A, B and C". */
function list(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The chance a voter prefers a over b, from the Bradley-Terry fit. */
const preferred = (a, b, { base = 10, scale = 400 } = {}) => 1 / (1 + base ** ((b.rating - a.rating) / scale));

/** The headline: one leader, or several the votes can't yet separate. */
function headline(ranked, method) {
  const leaders = ranked.filter((m) => m.rank === 1);
  const [top, second] = ranked;
  if (!second) return { title: `${top.name} leads`, sub: 'It’s the only model with enough votes to be ranked so far.' };
  const edge = percent(preferred(top, second, method));
  if (leaders.length === 1) {
    return {
      title: `${top.name} leads`,
      sub: `Its whole interval sits above the runner-up’s. Voters would pick it over ${second.name} about ${edge} of the time.`,
    };
  }
  return {
    title: `${WORDS[leaders.length] ?? leaders.length} models share the lead`,
    sub: `${list(leaders.map((m) => m.name))}: their intervals overlap, so the votes can’t separate them yet. On rating, ${top.name} is ahead, preferred over ${second.name} about ${edge} of the time.`,
  };
}

// How far below the leader the chart looks. 400 points is 10 to 1: a model
// further down than that is simply far behind, and drawing all of it would
// squeeze the race at the top into a sliver. Its row says so with an arrow.
const REACH = 400;

/** The chart's rating range and gridlines, from the leaders down. */
function leadScale(ranked) {
  const top = ranked[0];
  let min = Math.max(Math.min(...ranked.map((m) => m.low)), top.rating - REACH);
  let max = Math.max(...ranked.map((m) => m.high));
  const pad = Math.max((max - min) * 0.05, 8);
  min -= pad;
  max += pad;
  const step = [10, 25, 50, 100, 200, 500].find((s) => (max - min) / s <= 6) ?? 1000;
  const ticks = [];
  for (let t = Math.ceil(min / step) * step; t <= max; t += step) ticks.push(t);
  const at = (rating) => Math.min(100, Math.max(0, ((rating - min) / (max - min)) * 100));
  return { ticks, at, min };
}

/** Draws the chart into #leads, from /api/leaderboard's answer. */
export function drawLeads(data) {
  const figure = document.getElementById('leads');
  if (!figure) return;
  const ranked = data.models.filter((m) => !m.provisional);
  const unranked = data.models.filter((m) => m.provisional);
  if (!ranked.length) {
    figure.hidden = true;
    return;
  }

  const drawn = leadScale(ranked);
  const { title, sub } = headline(ranked, data.method);
  document.getElementById('leads-title').textContent = title;
  document.getElementById('leads-sub').textContent = sub;

  // The axis: the same gridlines as the beams, and where an average model sits.
  const center = data.method?.center ?? 1000;
  const axis = document.getElementById('leads-axis');
  axis.replaceChildren(
    ...drawn.ticks.map((tick) => {
      const label = el('span', 'leads-tick', count(tick));
      label.style.left = `${drawn.at(tick)}%`;
      return label;
    }),
  );

  const tiers = new Map(); // rank -> how many ranked models share it
  for (const m of ranked) tiers.set(m.rank, (tiers.get(m.rank) ?? 0) + 1);

  const rows = document.getElementById('leads-rows');
  const items = [];
  ranked.forEach((model, i) => {
    const shared = tiers.get(model.rank) > 1;
    const first = i === 0 || ranked[i - 1].rank !== model.rank;
    const last = i === ranked.length - 1 || ranked[i + 1].rank !== model.rank;
    items.push(leadRow(model, drawn, center, { first, last, shared, lit: model.rank === 1 }));
  });
  if (unranked.length) {
    const divider = el('li', 'leads-divider', `Not ranked yet: fewer than ${data.provisionalBelow} votes`);
    divider.setAttribute('aria-hidden', 'true');
    items.push(divider, ...unranked.map((model) => leadRow(model, drawn, center, {})));
  }
  rows.replaceChildren(...items);

  wireTip(figure, data, tiers);
  figure.hidden = false;
}

function leadRow(model, { ticks, at, min }, center, { first, last, shared, lit }) {
  const li = el('li', 'lead-row');
  li.dataset.id = model.id;
  li.tabIndex = 0;
  if (model.provisional) li.classList.add('is-provisional');
  if (lit) li.classList.add('is-lit');
  if (shared) li.classList.add('is-shared');
  if (first) li.classList.add('tier-first');
  if (last) li.classList.add('tier-last');

  const rank = el('span', 'lead-rank', model.rank && first ? String(model.rank) : '');
  rank.setAttribute('aria-hidden', 'true');

  const name = el('span', 'lead-name');
  name.append(el('span', 'lead-model', model.name));
  if (model.provider) name.append(el('span', 'lead-provider', model.provider));

  const plot = el('span', 'lead-plot');
  plot.setAttribute('aria-hidden', 'true');
  for (const tick of ticks) {
    const line = el('i', 'lead-grid');
    line.style.left = `${at(tick)}%`;
    plot.append(line);
  }
  if (center > min) {
    const average = el('i', 'lead-average');
    average.style.left = `${at(center)}%`;
    plot.append(average);
  }
  if (model.high > min) {
    const beam = el('i', 'lead-beam');
    if (model.low < min) beam.classList.add('is-cut');
    beam.style.left = `${at(model.low)}%`;
    beam.style.width = `${Math.max(at(model.high) - at(model.low), 0.5)}%`;
    // Brightest at the rating, as in the standings table.
    if (model.high > model.low) beam.style.setProperty('--at', `${((model.rating - model.low) / (model.high - model.low)) * 100}%`);
    plot.append(beam);
  }
  if (model.rating > min) {
    const dot = el('i', 'lead-dot');
    dot.style.left = `${at(model.rating)}%`;
    plot.append(dot);
  } else {
    // Off the chart to the left: an arrow at the edge, the figure in the value column.
    plot.append(el('i', 'lead-off'));
  }

  const value = el('span', 'lead-value', count(Math.round(model.rating)));

  const where = model.rank ? `ranked ${model.rank}` : 'not ranked yet';
  li.setAttribute(
    'aria-label',
    `${model.name}, ${where}, rating ${count(Math.round(model.rating))}, 95% interval ${count(Math.round(model.low))} to ${count(Math.round(model.high))}`,
  );
  li.append(rank, name, plot, value);
  return li;
}

/* The detail card ------------------------------------------------------------ */

let wired = null; // the figure the listeners are on

function wireTip(figure, data, tiers) {
  const tip = document.getElementById('leads-tip');
  const byId = new Map(data.models.map((m) => [m.id, m]));
  figure.leads = { data, tiers, byId };
  if (wired === figure) return;
  wired = figure;

  let open = null; // the row the card belongs to
  let pinned = false;

  function fill(model) {
    const { data, tiers } = figure.leads;
    const others = data.models.filter((m) => m.id !== model.id);
    tip.replaceChildren();

    const head = el('p', 'tip-head');
    head.append(el('strong', 'tip-value', count(Math.round(model.rating))), el('span', 'tip-name', model.name));
    tip.append(head);

    const facts = el('ul', 'tip-facts');
    const share = tiers.get(model.rank) - 1;
    facts.append(
      el('li', '', `95% interval ${count(Math.round(model.low))} to ${count(Math.round(model.high))}`),
      el('li', '', model.rank ? (share ? `Rank ${model.rank}, shared with ${share} ${share === 1 ? 'other' : 'others'}` : `Rank ${model.rank}, on its own`) : `Not ranked until it has ${data.provisionalBelow} votes`),
      el('li', '', `${count(model.votes)} votes, ${model.votes ? percent((model.wins + model.ties / 2) / model.votes) : '0%'} won`),
    );
    tip.append(facts);

    if (others.length) {
      tip.append(el('p', 'tip-label', 'Voters would prefer it over'));
      const vs = el('ul', 'tip-vs');
      for (const other of others) {
        const li = el('li');
        const p = preferred(model, other, data.method);
        li.append(el('span', 'tip-other', other.name), el('strong', 'tip-chance', percent(p)));
        li.classList.toggle('is-ahead', p >= 0.5);
        vs.append(li);
      }
      tip.append(vs);
    }
  }

  function show(row, pin) {
    const model = figure.leads.byId.get(row.dataset.id);
    if (!model) return;
    pinned = pin;
    if (open !== row) {
      open?.classList.remove('is-open');
      open = row;
      row.classList.add('is-open');
      fill(model);
    }
    tip.hidden = false;
    // Under the row, from where the plot starts, kept inside the figure.
    const box = figure.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const plot = row.querySelector('.lead-plot').getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = Math.min(Math.max(plot.left - box.left, 0), box.width - width);
    tip.style.left = `${left}px`;
    tip.style.top = `${at.bottom - box.top + 6}px`;
  }

  function hide() {
    open?.classList.remove('is-open');
    open = null;
    pinned = false;
    tip.hidden = true;
  }

  const rowOf = (target) => target.closest?.('.lead-row');
  figure.addEventListener('pointerover', (event) => {
    const row = rowOf(event.target);
    if (row && event.pointerType === 'mouse' && !pinned) show(row, false);
  });
  figure.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && !pinned) hide();
  });
  figure.addEventListener('click', (event) => {
    const row = rowOf(event.target);
    if (!row) return;
    if (open === row && pinned) hide();
    else show(row, true);
  });
  figure.addEventListener('focusin', (event) => {
    const row = rowOf(event.target);
    if (row) show(row, pinned);
  });
  figure.addEventListener('focusout', (event) => {
    if (!figure.contains(event.relatedTarget)) hide();
  });
  document.addEventListener('pointerdown', (event) => {
    if (open && !figure.contains(event.target)) hide();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open) hide();
  });
  addEventListener('resize', () => open && show(open, pinned));
}

/** Whether someone is reading the chart right now, so it isn't redrawn under them. */
export const leadsInUse = () => {
  const tip = document.getElementById('leads-tip');
  return Boolean(tip && !tip.hidden);
};
