// The live numbers, in the HTML itself. The pages fill their standings from
// /api/leaderboard with JavaScript, which most crawlers (GPTBot, ClaudeBot,
// PerplexityBot, Bingbot's first pass) never run. So the Worker answers these
// paths itself:
//
//   /  and /leaderboard   the static page with the standings rows written in
//   /models/<id>          a page per model: its rating and its record against
//                         every other model (templates/model.html, filled)
//   /sitemap.xml          the built sitemap plus the model pages
//   /llms.txt             what the site is and the current standings, as Markdown
//
// The leaderboard's and each model's link-preview picture is drawn from the
// same standings (worker/og.js); its address is written in here, with a
// version that changes whenever what it shows does.
//
// Everything is string work on our own built markup (scripts/pages.mjs), so
// it runs the same under `node --test`. Rows written here carry
// `data-prerendered` on their table; the page's script takes that off when it
// draws the live table. No drawings on any of these: showing which model
// drew one would spoil the blind vote.
//
// Nothing here may show standings before the leaderboard opens, and nothing
// here may break a page: if the database or a marker fails, the plain static
// file is served instead.

import site from '../site.config.mjs';
import { winProbability } from './rating.js';

const SITE = site.url;
// How long one location keeps a rendered page. Browsers are told to ask again
// every time, so nobody is shown an older table than this.
const KEEP_S = 60;
const TEMPLATE = '/templates/model';
const MODEL_PATH = /^\/models\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})(\/?)$/;

/* Text ------------------------------------------------------------------- */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

const count = (n) => Number(n).toLocaleString('en-US');
const percent = (share) => `${Math.round(share * 100)}%`;
const winRate = (wins, ties, votes) => (votes ? percent((wins + ties / 2) / votes) : '');
const modelPath = (id) => `/models/${encodeURIComponent(id)}`;

// Search results cut a description at about 155 characters.
const DESCRIPTION_MAX = 155;

/** The first of these that fits in a search result, or else the shortest. */
function fit(...candidates) {
  return candidates.find((text) => text.length <= DESCRIPTION_MAX) ?? candidates.reduce((a, b) => (b.length < a.length ? b : a));
}

/** "A", "A and B", "A, B and C". */
function list(names) {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** JSON-LD for a <script>: nothing in it can close the tag. */
const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

/* Markup ----------------------------------------------------------------- */

class MarkupError extends Error {}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const openTag = (id) => new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bid="${escapeRegExp(id)}"[^>]*>`);

/** Rewrites the opening tag of the element with this id. */
function retag(html, id, change) {
  const found = html.match(openTag(id));
  if (!found) throw new MarkupError(`no element with id="${id}"`);
  return html.slice(0, found.index) + change(found[0]) + html.slice(found.index + found[0].length);
}

/** Shows a hidden element, marked as written here and not by the page's script. */
const reveal = (html, id, mark = true) =>
  retag(html, id, (tag) => tag.replace(/\s+hidden(?:="[^"]*")?(?=[\s>])/, '').replace(/>$/, mark ? ' data-prerendered>' : '>'));

/**
 * Replaces what is inside the element with this id. The element must not sit
 * inside, or hold, another of the same tag: the first closing tag ends it.
 */
function fill(html, id, content) {
  const found = html.match(openTag(id));
  if (!found) throw new MarkupError(`no element with id="${id}"`);
  const start = found.index + found[0].length;
  const end = html.indexOf(`</${found[1]}>`, start);
  if (end < 0) throw new MarkupError(`id="${id}" is never closed`);
  return html.slice(0, start) + content + html.slice(end);
}

const META = (attribute, name) => new RegExp(`<meta ${attribute}="${escapeRegExp(name)}" content="[^"]*">`);

/** Sets a meta tag's content. A tag the page doesn't have is an error only if `required`. */
function setMeta(html, attribute, name, content, required = false) {
  const tag = `<meta ${attribute}="${name}" content="${escapeHtml(content)}">`;
  if (META(attribute, name).test(html)) return html.replace(META(attribute, name), () => tag);
  if (required) throw new MarkupError(`no <meta ${attribute}="${name}">`);
  return html;
}

function beforeHeadEnd(html, markup) {
  const at = html.indexOf('</head>');
  if (at < 0) throw new MarkupError('no </head>');
  return `${html.slice(0, at)}  ${markup}\n  ${html.slice(at)}`;
}

/** Sets a meta tag's content, adding the tag at the end of the head if the page has none. */
function putMeta(html, attribute, name, content) {
  if (META(attribute, name).test(html)) return setMeta(html, attribute, name, content);
  return beforeHeadEnd(html, `<meta ${attribute}="${name}" content="${escapeHtml(content)}">`);
}

/* Link-preview pictures -------------------------------------------------- */

/**
 * What the link-preview picture of a model's page (`model`) or of the
 * leaderboard (no `model`) shows: names, a rank and a rating, never a
 * drawing (that would tell which model drew it). worker/og.js draws it;
 * null when there is nothing to show (no model is ranked yet).
 */
export function cardOf(data, model = null) {
  const ranked = data.models.filter((m) => !m.provisional);
  const who = (m) => ({ name: m.name, provider: m.provider || null, prerelease: Boolean(m.prerelease) });
  if (model) {
    return { kind: 'model', id: model.id, ...who(model), rank: model.provisional ? null : model.rank, of: ranked.length, rating: Math.round(model.rating) };
  }
  const leaders = ranked.filter((m) => m.rank === 1);
  if (!leaders.length) return null;
  return { kind: 'leaderboard', leaders: leaders.map(who), rating: Math.round(Math.max(...leaders.map((m) => m.rating))), of: ranked.length };
}

/** A short hash of what a card shows (FNV-1a), so its address changes when the picture does. */
function cardVersion(card) {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(card)) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return (hash >>> 0).toString(36);
}

/**
 * The card's address, from the site's root. The version is for link
 * previews, which keep a picture by its address for days: the picture
 * itself is always the current one (worker/og.js).
 */
export const cardPath = (card) =>
  `${card.kind === 'model' ? `/api/og/models/${encodeURIComponent(card.id)}` : '/api/og/leaderboard'}.png?v=${cardVersion(card)}`;

/** The card's words, for og:image:alt. */
export function cardAlt(card) {
  if (card.kind === 'leaderboard') {
    const names = list(card.leaders.map((m) => m.name));
    const lead = card.leaders.length === 1 ? `${names} leads` : `${names} share the lead among`;
    return `${lead} ${count(card.of)} AI models on ${site.name}’s blind AI SVG leaderboard, rated ${count(card.rating)}`;
  }
  return card.rank
    ? `${card.name} is rank ${card.rank} of ${count(card.of)} on ${site.name}’s blind AI SVG leaderboard, rated ${count(card.rating)}`
    : `${card.name} on ${site.name}’s blind AI SVG leaderboard: rated ${count(card.rating)}, not ranked yet`;
}

/** Points the page's link-preview picture at the card. */
function withCard(html, card) {
  if (!card) return html;
  const image = SITE + cardPath(card);
  let page = putMeta(html, 'property', 'og:image', image);
  page = putMeta(page, 'property', 'og:image:alt', cardAlt(card));
  return putMeta(page, 'name', 'twitter:image', image);
}

/* Standings rows --------------------------------------------------------- */

// A model that isn't released yet: src/tip.js shows the note on hover, focus or tap.
const PRERELEASE_TIP = ' data-tip="A code name for a model that isn’t out yet" aria-description="A code name for a model that isn’t out yet"';

/** The line under a stealth model's code name (src/tip.js writes the same words). */
const prereleaseNote = () => 'Stealth test model';

/** One row, as src/leaderboard.js draws it, without the beam (inline styles are blocked by our CSP). */
function row(model) {
  const up = Math.round(model.high - model.rating);
  const down = Math.round(model.rating - model.low);
  const rank = model.rank ? `<span class="rank">${model.rank}</span>` : '<span class="visually-hidden">Not ranked</span>';
  const provider = model.provider ? `<span class="model-provider">${escapeHtml(model.provider)}</span>` : '';
  return (
    `<tr${model.provisional ? ' class="is-provisional"' : ''}>` +
    `<td class="col-rank">${rank}</td>` +
    `<th class="col-model" scope="row"><a class="model-name" href="${escapeHtml(modelPath(model.id))}"${model.prerelease ? PRERELEASE_TIP : ''}>${escapeHtml(model.name)}</a>${provider}${model.prerelease ? `<span class="test-note">${escapeHtml(prereleaseNote())}</span>` : ''}</th>` +
    `<td class="col-rating"><span class="rating">${count(Math.round(model.rating))}</span>` +
    `<span class="rating-range">${up === down ? `±${up}` : `+${up} −${down}`}</span></td>` +
    `<td class="col-span"></td>` +
    `<td class="col-votes">${count(model.votes)}</td>` +
    `<td class="col-rate">${winRate(model.wins, model.ties, model.votes)}</td>` +
    `</tr>`
  );
}

function withStandings(html, data) {
  const ranked = data.models.filter((m) => !m.provisional);
  const unranked = data.models.filter((m) => m.provisional);
  let page = reveal(html, 'standings');
  page = fill(page, 'ranked', ranked.map(row).join(''));
  if (unranked.length) {
    const divider = `<tr class="divider"><th colspan="6" scope="rowgroup">Not ranked yet: fewer than ${data.provisionalBelow} votes</th></tr>`;
    page = fill(reveal(page, 'unranked', false), 'unranked', divider + unranked.map(row).join(''));
  }
  return page;
}

/* The leaderboard's head ------------------------------------------------- */

function leaderboardDescription(data) {
  const ranked = data.models.filter((m) => !m.provisional);
  const leaders = ranked.filter((m) => m.rank === 1).map((m) => m.name);
  if (!leaders.length) return null;
  const lead =
    leaders.length === 1
      ? ranked.length === 1
        ? `${leaders[0]} leads`
        : `${leaders[0]} leads ${count(ranked.length)} AI models`
      : `${list(leaders)} share the lead among ${count(ranked.length)} AI models`;
  const board = `${lead} on VectorBench’s blind AI SVG leaderboard, from ${count(data.votes)} votes`;
  return fit(`${board}, with 95% intervals, updated live.`, `${board}.`);
}

const ORGANIZATION = { '@type': 'Organization', name: site.name, url: `${SITE}/` };

function leaderboardData(data) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Dataset',
        name: 'VectorBench AI SVG generation leaderboard',
        description:
          'Ratings of AI models by how often people prefer their SVGs. Two models generate SVG for the same prompt, working with code and tools in a sandbox; people pick the one they prefer without seeing which model made it, and the votes are fitted into a rating for each model with a 95% interval.',
        url: `${SITE}/leaderboard`,
        creator: ORGANIZATION,
        ...(data.updatedAt ? { dateModified: data.updatedAt } : {}),
        isAccessibleForFree: true,
        // The votes it is fitted from are published under CC BY 4.0 (/independence).
        license: 'https://creativecommons.org/licenses/by/4.0/',
        measurementTechnique:
          'Blind pairwise votes between two models’ SVGs for the same prompt, fitted with a Bradley-Terry model and reported on the Elo scale. 95% intervals come from bootstrapping the votes.',
        variableMeasured: ['Rating (Bradley-Terry, Elo scale)', '95% interval of the rating', 'Rank', 'Votes', 'Win rate'],
        distribution: { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${SITE}/api/leaderboard` },
      },
      {
        '@type': 'ItemList',
        name: 'AI models by SVG generation rating',
        numberOfItems: data.models.length,
        itemListElement: data.models.map((m, i) => ({ '@type': 'ListItem', position: i + 1, name: m.name, url: SITE + modelPath(m.id) })),
      },
    ],
  };
}

function leaderboardPage(html, data) {
  let page = reveal(withStandings(html, data), 'board-note');
  const description = leaderboardDescription(data);
  if (description) {
    page = setMeta(page, 'name', 'description', description, true);
    page = setMeta(page, 'property', 'og:description', description);
    page = setMeta(page, 'name', 'twitter:description', description);
  }
  page = withCard(page, cardOf(data));
  return beforeHeadEnd(page, jsonLd(leaderboardData(data)));
}

const homePage = (html, data) => reveal(withStandings(html, data), 'favorites');

/* A model's page --------------------------------------------------------- */

/** The model's record against each opponent, strongest opponent first. */
async function rivals(env, model, models) {
  const { results } = await env.DB.prepare(
    `SELECT model_a, model_b, wins_a, wins_b, ties FROM pair_counts WHERE model_a = ?1 OR model_b = ?1`,
  )
    .bind(model.id)
    .all();
  const byId = new Map(models.map((m) => [m.id, m]));
  return results
    .map((pair) => {
      // pair_counts keeps each pair once, with the two ids in order.
      const isA = pair.model_a === model.id;
      const opponent = byId.get(isA ? pair.model_b : pair.model_a);
      const won = isA ? pair.wins_a : pair.wins_b;
      const lost = isA ? pair.wins_b : pair.wins_a;
      return { opponent, won, lost, even: pair.ties, votes: won + lost + pair.ties };
    })
    .filter((r) => r.opponent && r.votes > 0)
    .sort((x, y) => y.opponent.rating - x.opponent.rating);
}

function modelPage(html, data, model, record) {
  const ranked = data.models.filter((m) => !m.provisional);
  const name = model.name;
  const maker = model.provider || null;
  const url = SITE + modelPath(model.id);
  const title = `${name} SVG benchmark rating | ${site.name}`;
  const rating = count(Math.round(model.rating));
  const position = model.provisional ? null : `${model.rank} of ${ranked.length}`;

  const who = `${name}${maker ? ` (${maker})` : ''}`;
  const description = model.provisional
    ? fit(
        `${who} has ${count(model.votes)} votes so far on VectorBench’s blind AI SVG leaderboard. A model is ranked once it has ${data.provisionalBelow}.`,
        `${who} has ${count(model.votes)} votes so far on VectorBench’s blind AI SVG leaderboard.`,
      )
    : fit(
        `${who} is rank ${position} on VectorBench’s blind AI SVG leaderboard: rated ${rating} from ${count(model.votes)} votes, and its head-to-head record.`,
        `${who} is rank ${position} on VectorBench’s blind AI SVG leaderboard: rated ${rating} from ${count(model.votes)} votes.`,
        `${name} is rank ${position} on VectorBench’s blind AI SVG leaderboard, rated ${rating}.`,
      );
  const lede = model.provisional
    ? `${name}${maker ? `, from ${maker},` : ''} has ${count(model.votes)} votes so far on VectorBench. A model is ranked once it has ${data.provisionalBelow}.`
    : `${name}${maker ? `, from ${maker},` : ''} is rank ${position} on VectorBench, where people compare two AI models’ SVGs for the same prompt without knowing which model made which.`;

  const facts = [
    ['Rank', position ?? 'Not ranked yet'],
    ['Rating', rating],
    ['95% interval', `${count(Math.round(model.low))} to ${count(Math.round(model.high))}`],
    ['Votes', count(model.votes)],
    ['Won / lost / even', `${count(model.wins)} / ${count(model.losses)} / ${count(model.ties)}`],
    ['Win rate', winRate(model.wins, model.ties, model.votes)],
    ...(model.efforts.length ? [['Reasoning setting', model.efforts.join(', ')]] : []),
    ...(model.active ? [] : [['Status', 'No longer in the Battle Room']]),
  ];

  const rows = record.map(
    ({ opponent, won, lost, even, votes }) =>
      `<tr><th scope="row"><a href="${escapeHtml(modelPath(opponent.id))}">${escapeHtml(opponent.name)}</a></th>` +
      `<td>${count(votes)}</td><td>${count(won)}</td><td>${count(lost)}</td><td>${count(even)}</td>` +
      `<td>${winRate(won, even, votes)}</td><td>${percent(winProbability(model.rating, opponent.rating))}</td></tr>`,
  );

  // The head first: the template is a noindex page with no address of its own.
  const titleAt = html.match(/<title>[^<]*<\/title>/);
  if (!titleAt) throw new MarkupError('no <title>');
  let page = html.replace(titleAt[0], () => `<title>${escapeHtml(title)}</title>`);
  page = setMeta(page, 'name', 'description', description, true);
  page = setMeta(page, 'property', 'og:title', title);
  page = setMeta(page, 'property', 'og:description', description);
  page = setMeta(page, 'name', 'twitter:title', title);
  page = setMeta(page, 'name', 'twitter:description', description);
  page = withCard(page, cardOf(data, model));
  page = page
    .replace(/[ \t]*<meta name="robots" content="[^"]*">\n?/g, '')
    .replace(/[ \t]*<link rel="canonical" href="[^"]*">\n?/g, '')
    .replace(/[ \t]*<meta property="og:url" content="[^"]*">\n?/g, '');

  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: site.name, item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Leaderboard', item: `${SITE}/leaderboard` },
          { '@type': 'ListItem', position: 3, name, item: url },
        ],
      },
      {
        '@type': 'WebPage',
        url,
        name: title,
        description,
        ...(data.updatedAt ? { dateModified: data.updatedAt } : {}),
        isPartOf: { '@type': 'WebSite', name: site.name, url: `${SITE}/` },
        about: {
          '@type': 'SoftwareApplication',
          name,
          applicationCategory: 'AI model',
          ...(maker ? { creator: { '@type': 'Organization', name: maker } } : {}),
        },
      },
    ],
  };
  page = beforeHeadEnd(
    page,
    `<link rel="canonical" href="${escapeHtml(url)}">\n    <meta name="robots" content="max-image-preview:large">\n    <meta property="og:url" content="${escapeHtml(url)}">\n    ${jsonLd(structured)}`,
  );

  page = fill(page, 'model-name', model.prerelease ? `<span tabindex="0"${PRERELEASE_TIP}>${escapeHtml(name)}</span>` : escapeHtml(name));
  if (model.prerelease) {
    const note = `<p class="test-note">${escapeHtml(prereleaseNote())}</p>`;
    page = page.replace('</h1>', () => `</h1>\n        ${note}`);
  }
  page = fill(page, 'model-lede', escapeHtml(lede));
  page = fill(page, 'model-facts', facts.map(([term, value]) => `<dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd>`).join(''));
  return fill(page, 'rivals-rows', rows.join(''));
}

/* The sitemap ------------------------------------------------------------ */

function sitemap(xml, data) {
  const at = xml.lastIndexOf('</urlset>');
  if (at < 0) throw new MarkupError('no </urlset>');
  const day = /^\d{4}-\d{2}-\d{2}/.exec(data.updatedAt ?? '')?.[0];
  const urls = data.models.map(
    (m) => `  <url>\n    <loc>${escapeHtml(SITE + modelPath(m.id))}</loc>${day ? `\n    <lastmod>${day}</lastmod>` : ''}\n  </url>\n`,
  );
  return xml.slice(0, at) + urls.join('') + xml.slice(at);
}

/* llms.txt --------------------------------------------------------------- */

const cell = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/[\\|[\]<>*_`]/g, '\\$&');
const describe = (id) => site.pages.find((page) => page.id === id)?.description ?? '';

/** The site for a language model, as Markdown (llmstxt.org). `data` is null when there are no standings to give. */
function llmsText(data) {
  const lines = [
    `# ${site.name}`,
    '',
    '> VectorBench rates AI models by blind votes on the SVGs they generate. Two models generate SVG for the same prompt, working with code and tools in a sandbox, people pick the one they prefer without seeing which model made it, and the votes are fitted into Bradley-Terry ratings with 95% intervals.',
    '',
    'Each model is sent the same request, word for word, at the highest reasoning setting it can finish an SVG at, and its first answer is kept: no retries, no choosing the best of several, no edits. Only frontier models are asked. Model names stay hidden until a vote is cast. A tie counts as half a win for each side. A model’s rank is one more than the number of models whose whole interval sits above its own.',
    '',
    `You’re welcome to quote the leaderboard and link to it, with credit to VectorBench (${SITE}/leaderboard).`,
    '',
  ];

  if (data?.models.length) {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(data.updatedAt ?? '')?.[0];
    lines.push(
      '## Standings',
      '',
      `${day ? `Updated ${day}, ` : 'From '}${count(data.votes)} votes. A model with fewer than ${data.provisionalBelow} votes has a rating but no rank yet.`,
      '',
      '| Rank | Model | Maker | Rating | 95% interval | Votes | Win rate |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...data.models.map(
        (m) =>
          `| ${m.rank ?? 'Not ranked yet'} | ${cell(m.name)} | ${cell(m.provider)} | ${count(Math.round(m.rating))} | ` +
          `${count(Math.round(m.low))} to ${count(Math.round(m.high))} | ${count(m.votes)} | ${winRate(m.wins, m.ties, m.votes)} |`,
      ),
      '',
    );
  }

  lines.push(
    '## Pages',
    '',
    `- [Leaderboard](${SITE}/leaderboard): ${describe('leaderboard')}`,
    `- [Battle Room](${SITE}/arena): ${describe('arena')}`,
    `- [Method](${SITE}/method): ${describe('method')}`,
    `- [FAQ](${SITE}/faq): ${describe('faq')}`,
    `- [Partners](${SITE}/partners): ${describe('partners')}`,
    '',
  );

  if (data?.models.length) {
    lines.push(
      '## Models',
      '',
      ...data.models.map(
        (m) => `- [${cell(m.name)}](${SITE}${modelPath(m.id)}): ${m.provider ? `${cell(m.provider)}. ` : ''}Its rating, and its record against every other model.`,
      ),
      '',
    );
  }

  lines.push(
    '## Data',
    '',
    `- [Leaderboard as JSON](${SITE}/api/leaderboard): The current ratings, intervals, ranks and vote counts for every model.`,
    `- [Audience as JSON](${SITE}/api/audience): Votes counted in all, and votes, voters and page views in the last seven days.`,
    '',
    '## Optional',
    '',
    `- [Independence](${SITE}/independence): ${describe('independence')}`,
    `- [Sponsors](${SITE}/sponsors): ${describe('sponsors')}`,
    `- [For labs](${SITE}/labs): ${describe('labs')}`,
    `- [Privacy](${SITE}/privacy): ${describe('privacy')}`,
    `- [Terms](${SITE}/terms): ${describe('terms')}`,
    '',
  );
  return lines.join('\n');
}

/* Answering -------------------------------------------------------------- */

/** A static file, asked for plainly: never a 304, whatever the browser sent. */
const asset = (env, url, path) => env.ASSETS.fetch(new Request(new URL(path, url.origin), { method: 'GET' }));

/** The asset's headers on a body written here. Its ETag described the file, not this. */
function rewritten(response, text) {
  const headers = new Headers(response.headers);
  for (const name of ['ETag', 'Last-Modified', 'Content-Length', 'Content-Encoding']) headers.delete(name);
  return new Response(text, { status: 200, headers });
}

/**
 * Keeps a rendered answer at this location for KEEP_S seconds, under the
 * path alone (a query string changes nothing here). `render` answers with
 * null when it has nothing of its own to say; that is never kept.
 */
async function kept(url, ctx, render) {
  const cache = globalThis.caches?.default;
  const key = new Request(url.origin + url.pathname, { method: 'GET' });
  const hit = cache ? await cache.match(key).catch(() => null) : null;
  let response = hit ?? (await render());
  if (!response) return null;
  if (!hit && cache) {
    const copy = new Response(response.clone().body, response);
    copy.headers.set('Cache-Control', `public, max-age=${KEEP_S}`);
    ctx.waitUntil(cache.put(key, copy).catch((error) => console.error('seo: not cached:', error)));
  }
  response = new Response(response.body, response);
  response.headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  return response;
}

// One isolate's copy of the standings, reused for a few seconds, so a run of
// requests for made-up /models/<id> addresses (never cached: they 404) can't
// each cost the database a leaderboard read. Keyed on env so tests don't share.
const MEMO_MS = 10_000;
const memo = new WeakMap();

/** The standings if they are public and there are any, else null. */
export async function openStandings(env, standings) {
  let held = memo.get(env);
  if (!held || Date.now() - held.at > MEMO_MS) {
    held = { at: Date.now(), data: standings(env) };
    memo.set(env, held);
    // A failed read isn't kept: the next request tries again.
    held.data.catch(() => memo.get(env) === held && memo.delete(env));
  }
  const data = await held.data;
  return data && !data.locked && Array.isArray(data.models) && data.models.length ? data : null;
}

/** A static page with the standings written in, or null to serve the file as it is. */
async function page(env, url, standings, write) {
  const data = await openStandings(env, standings);
  if (!data) return null;
  const file = await asset(env, url, url.pathname);
  // A redirect or a missing file is the asset server's to answer.
  if (file.status !== 200) return null;
  return rewritten(file, write(await file.text(), data));
}

async function model(env, url, standings, id) {
  const data = await openStandings(env, standings);
  // No page before the board opens, for a model nobody has voted on, or for an unknown id.
  const found = data?.models.find((m) => m.id === id);
  if (!found) return null;
  const file = await asset(env, url, TEMPLATE);
  if (file.status !== 200) throw new MarkupError(`${TEMPLATE} answered ${file.status}`);
  const response = rewritten(file, modelPage(await file.text(), data, found, await rivals(env, found, data.models)));
  // The template is unlisted; the page made from it is not.
  response.headers.delete('X-Robots-Tag');
  return response;
}

async function llms(env, standings) {
  let data = null;
  try {
    data = await openStandings(env, standings);
  } catch (error) {
    console.error('seo: llms.txt without standings:', error);
  }
  return new Response(llmsText(data), {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * Answers the paths above, or returns null for the caller to serve the
 * static file (which, for an address with no file, is the 404 page).
 *
 * `standings(env)` gives what /api/leaderboard answers with, as an object:
 * `{ locked: true, … }` until the leaderboard opens.
 */
export async function seoResponse(request, url, env, ctx, { standings }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const { pathname } = url;

  if (pathname === '/models' || pathname === '/models/') return Response.redirect(`${url.origin}/leaderboard`, 301);
  const named = pathname.match(MODEL_PATH);
  if (named?.[2]) return Response.redirect(`${url.origin}/models/${named[1]}`, 301);

  let render;
  if (pathname === '/') render = () => page(env, url, standings, homePage);
  else if (pathname === '/leaderboard') render = () => page(env, url, standings, leaderboardPage);
  else if (pathname === '/sitemap.xml') render = () => page(env, url, standings, sitemap);
  else if (pathname === '/llms.txt') render = () => llms(env, standings);
  else if (named) render = () => model(env, url, standings, named[1]);
  else return null;

  try {
    return await kept(url, ctx, render);
  } catch (error) {
    console.error(`seo: ${pathname} served as the static file:`, error);
    return null;
  }
}
