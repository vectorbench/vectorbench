// The standings, on the leaderboard page and the home page: one row per
// model, best first, with its rating drawn on a shared scale as a dot (the
// rating) inside a beam (its 95% interval). No drawings here: showing which
// model drew one would spoil the blind vote in the Battle Room.

import { api, count } from './api.js';
import { mountCriteria } from './criteria.js';
import { drawLeads, leadsInUse } from './leads.js';
import { markPrerelease, prereleaseNote } from './tip.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** The rating range the beams are drawn on, and where its gridlines go. */
function scale(models) {
  const basis = models.some((m) => !m.provisional) ? models.filter((m) => !m.provisional) : models;
  let min = Math.min(...basis.map((m) => m.low));
  let max = Math.max(...basis.map((m) => m.high));
  const pad = Math.max((max - min) * 0.06, 8);
  min -= pad;
  max += pad;
  const step = [10, 25, 50, 100, 200, 500].find((s) => (max - min) / s <= 6) ?? 1000;
  const ticks = [];
  for (let t = Math.ceil(min / step) * step; t <= max; t += step) ticks.push(t);
  const at = (rating) => Math.min(100, Math.max(0, ((rating - min) / (max - min)) * 100));
  return { ticks, at };
}

const REFRESH_MS = 5000; // how often an open page asks for the count and standings again

/* Rows ---------------------------------------------------------------------- */

/**
 * Shown is shown: an element the Worker filled in for readers without
 * JavaScript (worker/seo.js) stays out of sight here until it has live numbers.
 */
function reveal(node) {
  if (!node) return;
  node.removeAttribute('data-prerendered');
  node.hidden = false;
}

export function row(model, { ticks, at }) {
  const tr = el('tr');
  if (model.provisional) tr.className = 'is-provisional';

  const rank = el('td', 'col-rank');
  if (model.rank) rank.append(el('span', 'rank', String(model.rank)));
  else rank.append(el('span', 'visually-hidden', 'Not ranked'));

  const name = el('th', 'col-model');
  name.scope = 'row';
  // Each model has a page of its own (worker/seo.js writes the same markup).
  const link = el('a', 'model-name', model.name);
  link.href = `/models/${encodeURIComponent(model.id)}`;
  markPrerelease(link, model.prerelease);
  name.append(link);
  if (model.provider) name.append(el('span', 'model-provider', model.provider));
  if (model.prerelease) name.append(el('span', 'test-note', prereleaseNote()));

  const rating = el('td', 'col-rating');
  rating.append(el('span', 'rating', count(Math.round(model.rating))));
  const up = Math.round(model.high - model.rating);
  const down = Math.round(model.rating - model.low);
  rating.append(el('span', 'rating-range', up === down ? `±${up}` : `+${up} −${down}`));

  const span = el('td', 'col-span');
  const track = el('span', 'track');
  for (const tick of ticks) {
    const line = el('i', 'tick');
    line.setAttribute('aria-hidden', 'true');
    line.style.left = `${at(tick)}%`;
    track.append(line);
  }
  const low = at(model.low);
  const high = at(model.high);
  const dot = at(model.rating);
  const beam = el('span', 'beam');
  beam.setAttribute('aria-hidden', 'true');
  beam.style.left = `${low}%`;
  beam.style.width = `${Math.max(high - low, 0.5)}%`;
  beam.style.setProperty('--at', `${high > low ? ((dot - low) / (high - low)) * 100 : 50}%`);
  track.append(beam);
  track.setAttribute('aria-hidden', 'true');
  span.append(track);

  const votes = el('td', 'col-votes', count(model.votes));
  const rate = el('td', 'col-rate', model.votes ? `${Math.round(((model.wins + model.ties / 2) / model.votes) * 100)}%` : '');

  tr.append(rank, name, rating, span, votes, rate);
  return tr;
}

/* Closed board ---------------------------------------------------------- */

/** The standings aren't public yet: how many votes there are, and how many it takes. */
function showLock(data, { summary, section }) {
  const lock = document.getElementById('board-lock');
  if (!lock) return;
  const left = Math.max(data.goal - data.votes, 0);
  document.getElementById('lock-title').textContent = left
    ? `The leaderboard opens at ${count(data.goal)} votes`
    : `The leaderboard opens once every model has ${count(data.perModel)} votes`;
  // The bar follows whichever condition is further from met.
  const [now, max] = left ? [data.votes, data.goal] : [data.fewest, data.perModel];
  const meter = document.getElementById('lock-meter');
  meter.setAttribute('aria-valuemax', String(max));
  meter.setAttribute('aria-valuenow', String(Math.min(now, max)));
  document.getElementById('lock-fill').style.width = `${Math.min(100, (now / max) * 100)}%`;
  document.getElementById('lock-count').textContent = left
    ? `${count(data.votes)} so far. ${count(left)} to go.`
    : `${count(data.votes)} votes so far. The least-voted model has ${count(data.fewest)}.`;
  document.getElementById('views')?.setAttribute('hidden', '');
  if (summary) {
    summary.textContent = 'Hidden until the votes are in.';
    summary.hidden = false;
  }
  lock.hidden = false;
  // Standings the Worker wrote into the page are stale once the board is closed.
  for (const id of ['standings', 'board-note']) {
    const stale = document.getElementById(id);
    if (stale?.hasAttribute('data-prerendered')) {
      stale.removeAttribute('data-prerendered');
      stale.hidden = true;
    }
  }
  if (section) {
    // Nothing more to see on /leaderboard yet, so no link to it.
    section.querySelector('.favorites-head .home-link')?.setAttribute('hidden', '');
    reveal(section);
    document.body.classList.add('has-wall');
  }
}

/**
 * Fills #standings. On the leaderboard page it also writes the summary and
 * the note; on the home page it reveals the #favorites section, which stays
 * hidden until a model has votes.
 */
export async function mountLeaderboard() {
  const summary = document.getElementById('board-summary');
  const table = document.getElementById('standings');
  const section = document.getElementById('favorites');
  let shown = null; // which answer is on the page

  function show(data) {
    if (data.locked) return showLock(data, { summary, section });
    // The board can open while the page is up: the count gives way to the table.
    document.getElementById('board-lock')?.setAttribute('hidden', '');

    const ranked = data.models.filter((m) => !m.provisional);
    const unranked = data.models.filter((m) => m.provisional);

    const waiting = data.waiting
      ? `${count(data.waiting)} ${data.waiting === 1 ? 'model is' : 'models are'} waiting for ${data.waiting === 1 ? 'its' : 'their'} first votes.`
      : '';
    if (!data.models.length) {
      if (summary) {
        summary.textContent = waiting || 'No models have been added yet.';
        summary.hidden = false;
      }
      return;
    }
    // The leaderboard page leads with its chart instead of a line of counts.
    if (summary) {
      summary.textContent = waiting;
      summary.hidden = !waiting;
    }

    const drawn = scale(data.models);
    drawLeads(data);
    const axis = document.getElementById('axis');
    axis.replaceChildren(
      ...drawn.ticks.map((tick) => {
        const label = el('span', 'axis-label', count(tick));
        label.style.left = `${drawn.at(tick)}%`;
        return label;
      }),
    );

    document.getElementById('ranked').replaceChildren(...ranked.map((m) => row(m, drawn)));
    const body = document.getElementById('unranked');
    body.replaceChildren();
    body.hidden = !unranked.length;
    if (unranked.length) {
      const heading = el('tr', 'divider');
      const cell = el('th', '', `Not ranked yet: fewer than ${data.provisionalBelow} votes`);
      cell.colSpan = 6;
      cell.scope = 'rowgroup';
      heading.append(cell);
      body.append(heading, ...unranked.map((m) => row(m, drawn)));
    }

    reveal(table);
    // The switch between the two charts, on the leaderboard page.
    document.getElementById('views')?.removeAttribute('hidden');
    reveal(document.getElementById('board-note'));
    if (section) {
      section.querySelector('.favorites-head .home-link')?.removeAttribute('hidden');
      reveal(section);
      // The pitch keeps the first screen to itself; the standings start below it.
      document.body.classList.add('has-wall');
    }
  }

  async function refresh() {
    let data;
    try {
      data = await api('/api/leaderboard');
    } catch (error) {
      // A missed update is not worth a message; a first load that fails is.
      if (shown === null && summary) summary.textContent = error.message;
      return;
    }
    const answer = `${data.locked ? 'locked' : 'open'} ${data.votes} ${data.fewest ?? data.updatedAt}`;
    if (answer === shown) return;
    // The chart isn't redrawn under someone reading a model's numbers.
    if (shown !== null && leadsInUse()) return;
    shown = answer;
    show(data);
  }

  mountCriteria();
  await refresh();
  // Votes keep arriving, so the page follows them while it is in view.
  setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, REFRESH_MS);
}
