// Signals: what the trackers notice outside the site, for Grok Bot to post about.
//
// Two trackers run on the site's 2-minute cron (TRACK_CRON, worker/index.js):
//   models  worker/track-models.js  ids that appear in, or leave, the labs' API model lists
//   news    worker/track-news.js    the labs' changelogs, release notes and news pages
// Each exports `check(env, t)` and returns the rows it noticed; this file
// keeps them (the `signals` table, one row per `ref`), wakes the bot through
// its routine webhook, and answers its `signals` tool on /mcp (worker/bot.js).
// Nothing here writes a post: the bot does that, within its own limits.
//
// A row a tracker returns:
//   { kind, lab, subject, ref, url?, data?, sighting?, confirmed? }
//   kind       'model_new' | 'model_gone' | 'announcement'
//   ref        the tracker's own key for the thing noticed; a second row with the same ref is ignored
//   data       anything else worth telling the bot, as JSON. For models, `ids` lists the model ids
//   sighting   true for a model id the lab hasn't announced. A post naming it is held for the owner,
//              unless it links a page the news tracker reported (the lab's own words: officialLinked)
//   confirmed  false to keep it from the bot until the tracker calls t.confirm([ref]) (or t.withdraw)
//
// What a tracker is handed as `t`:
//   fetcher(url, init)            fetch, stood in for by the tests
//   getState(key) / setState(key, value)   its own notes between runs (signal_state), as JSON
//   announce(ids)                 the lab has announced these model ids: they stop being sightings
//   confirm(refs) / withdraw(refs)  tell the bot about rows kept back, or drop them untold
//
// TRACK_OFF (a Worker variable, e.g. "news" or "models,news") pauses trackers.

import { check as checkModels } from './track-models.js';
import { check as checkNews } from './track-news.js';

const SITE = 'https://vectorbench.ai';
/** The cron the trackers run on (wrangler.jsonc). */
export const TRACK_CRON = '*/2 * * * *';
/** How long a model id the lab hasn't announced stays a sighting. */
export const SIGHTING_DAYS = 7;
// A signal the webhook couldn't be told about is given up on after this long: old news isn't news.
const STALE_HOURS = 6;
const TELL_AT_ONCE = 20;
const KINDS = new Set(['model_new', 'model_gone', 'announcement']);
const TRACKERS = { models: checkModels, news: checkNews };

const now = () => new Date().toISOString();
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();

/* Model ids in a post --------------------------------------------------------- */

/**
 * The names a model id may go by in a sentence: the id without its provider
 * path, and without a trailing date or stage ("gpt-6.3-sol-preview-2026-12-09"
 * is also "gpt-6.3-sol-preview" and "gpt-6.3-sol").
 */
export function stems(id) {
  let s = String(id ?? '').toLowerCase().trim();
  s = s.slice(s.lastIndexOf('/') + 1);
  const out = [];
  while (s && !out.includes(s)) {
    out.push(s);
    s = s.replace(/[-_@:.](?:\d{4}-\d{2}-\d{2}|\d{8}|\d{6}|\d{4}|latest|preview|exp|experimental|beta)$/, '');
  }
  return out;
}

/** Whether the text names the model: "GPT-6.3 Sol" names gpt-6.3-sol, "GPT-6.2" doesn't name gpt-6. */
export function namesModel(text, id) {
  const said = String(text ?? '').toLowerCase();
  return stems(id).some((stem) => {
    const parts = stem.match(/[a-z]+|\d+/g) ?? [];
    if (!parts.length || parts.join('').length < 2) return false;
    return new RegExp(`(?<![a-z0-9])${parts.join('[\\s._-]*')}(?![a-z0-9]|[.-]\\d)`).test(said);
  });
}

const idsOf = (row) => {
  try {
    const ids = JSON.parse(row.data ?? '{}').ids;
    if (Array.isArray(ids) && ids.length) return ids.map(String);
  } catch {}
  return [row.subject];
};

/** The unannounced model id a post names, if it names one: such a post waits for the owner (worker/bot.js). */
export async function sightingNamed(env, text) {
  const { results } = await env.DB.prepare(`SELECT subject, data FROM signals WHERE sighting = 1 AND kind = 'model_new' AND first_seen_at >= ?`)
    .bind(hoursAgo(SIGHTING_DAYS * 24))
    .all();
  for (const row of results) {
    const id = idsOf(row).find((one) => namesModel(text, one));
    if (id) return id;
  }
  return null;
}

/** How long a model counts as newly released: the days a post about it may carry a link. */
export const RELEASE_DAYS = 7;

/**
 * The newly released model a post names, or null. A release is a model that
 * writes text and appeared in a lab's API list in the last RELEASE_DAYS (the
 * models tracker saw it), or one that joined or first ranked on our own board
 * in that time. Links cost 13x a plain post on X's API, so the bot's posts
 * with a link are kept for these (worker/bot.js).
 */
export async function releaseNamed(env, text) {
  const since = hoursAgo(RELEASE_DAYS * 24);
  const { results } = await env.DB.prepare(`SELECT subject, data FROM signals WHERE kind = 'model_new' AND first_seen_at >= ?`).bind(since).all();
  for (const row of results) {
    let writes = true;
    try {
      writes = JSON.parse(row.data ?? '{}').text !== false;
    } catch {}
    const id = writes && idsOf(row).find((one) => namesModel(text, one));
    if (id) return id;
  }
  const { results: events } = await env.DB.prepare(`SELECT data FROM bot_events WHERE kind IN ('joined', 'ranked') AND created_at >= ?`).bind(since).all();
  for (const row of events) {
    try {
      const event = JSON.parse(row.data ?? '{}');
      const name = [event.name, event.model].find((one) => one && namesModel(text, String(one)));
      if (name) return String(name);
    } catch {}
  }
  return null;
}

// A page's address as it is compared: no fragment, query, trailing slash or "www.".
const pageOf = (link) => {
  try {
    const url = new URL(String(link).replace(/[.,;:!?)\]'"’”]+$/, ''));
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
};

/**
 * Whether a post links a page the news tracker reported: a lab's own
 * changelog entry, release note, news post or new subpage. A summary of what
 * the lab itself published needs nobody's say, whatever model it names.
 */
export async function officialLinked(env, text) {
  const linked = (String(text ?? '').match(/https:\/\/[^\s<>]+/g) ?? []).map(pageOf).filter(Boolean);
  if (!linked.length) return false;
  const { results } = await env.DB.prepare(`SELECT url FROM signals WHERE kind = 'announcement' AND url IS NOT NULL AND first_seen_at >= ?`)
    .bind(hoursAgo(SIGHTING_DAYS * 24))
    .all();
  const pages = new Set(results.map((row) => pageOf(row.url)));
  return linked.some((page) => pages.has(page));
}

/* Keeping what the trackers found ---------------------------------------------- */

const clip = (value, max) => String(value ?? '').trim().slice(0, max);

/** Keeps a tracker's rows; one it has already handed in (same ref) is ignored. Returns how many were new. */
export async function recordSignals(env, h, tracker, rows) {
  const at = now();
  const insert = env.DB.prepare(
    `INSERT OR IGNORE INTO signals (id, tracker, kind, lab, subject, url, data, ref, sighting, first_seen_at, confirmed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const statements = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const kind = String(row?.kind ?? '');
    const lab = clip(row?.lab, 60);
    const subject = clip(row?.subject, 400);
    const ref = clip(row?.ref, 400);
    if (!KINDS.has(kind) || !lab || !subject || !ref) {
      console.error(`signals: a ${tracker} row was dropped (kind, lab, subject and ref are needed):`, JSON.stringify(row).slice(0, 300));
      continue;
    }
    const url = /^https:\/\/\S{4,800}$/.test(String(row.url ?? '')) ? String(row.url) : null;
    let data = '{}';
    try {
      const text = JSON.stringify(row.data ?? {});
      if (text.length <= 16_000) data = text;
    } catch {}
    statements.push(
      insert.bind(h.newId(), tracker, kind, lab, subject, url, data, `${tracker}:${ref}`, row.sighting && kind === 'model_new' ? 1 : 0, at, row.confirmed === false ? null : at, at),
    );
  }
  if (!statements.length) return 0;
  const done = await env.DB.batch(statements);
  return done.reduce((n, one) => n + (one.meta?.changes ?? 0), 0);
}

/** The lab has announced these model ids: rows about them stop being sightings. Returns how many changed. */
export async function announce(env, ids) {
  const announced = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean);
  if (!announced.length) return 0;
  const { results } = await env.DB.prepare(`SELECT id, subject, data FROM signals WHERE sighting = 1`).all();
  const cleared = results.filter((row) => idsOf(row).some((mine) => announced.some((theirs) => stems(theirs).some((stem) => stems(mine).includes(stem))))).map((row) => row.id);
  if (!cleared.length) return 0;
  await env.DB.batch(cleared.map((id) => env.DB.prepare(`UPDATE signals SET sighting = 0 WHERE id = ?`).bind(id)));
  return cleared.length;
}

const refsOf = (tracker, refs) => (Array.isArray(refs) ? refs : []).map((ref) => `${tracker}:${clip(ref, 400)}`);

/** Rows a tracker kept back are now sure: the bot is told on this run. */
export async function confirm(env, tracker, refs) {
  const at = now();
  const all = refsOf(tracker, refs);
  if (all.length) await env.DB.batch(all.map((ref) => env.DB.prepare(`UPDATE signals SET confirmed_at = ? WHERE ref = ? AND confirmed_at IS NULL`).bind(at, ref)));
}

/** Rows a tracker kept back turned out to be nothing (an id listed and pulled straight back): dropped, untold. */
export async function withdraw(env, tracker, refs) {
  const all = refsOf(tracker, refs);
  if (all.length) await env.DB.batch(all.map((ref) => env.DB.prepare(`DELETE FROM signals WHERE ref = ? AND confirmed_at IS NULL`).bind(ref)));
}

async function getState(env, key) {
  const row = await env.DB.prepare(`SELECT value FROM signal_state WHERE key = ?`).bind(key).first();
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

async function setState(env, key, value) {
  await env.DB.prepare(`INSERT INTO signal_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, JSON.stringify(value ?? null), now())
    .run();
}

/* Telling the bot --------------------------------------------------------------- */

const shown = (row) => {
  let data = {};
  try {
    data = JSON.parse(row.data ?? '{}');
  } catch {}
  return { ...data, id: row.id, tracker: row.tracker, kind: row.kind, lab: row.lab, subject: row.subject, url: row.url, sighting: Boolean(row.sighting), at: row.first_seen_at };
};

/**
 * Sends the bot's routine webhook (GROK_WEBHOOK_URL, with GROK_WEBHOOK_KEY as
 * the Bearer token) what there is to post about. True when it took it.
 */
export async function wakeBot(env, h, payload) {
  if (!env.GROK_WEBHOOK_URL) return false;
  try {
    const response = await h.fetcher(env.GROK_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(env.GROK_WEBHOOK_KEY ? { Authorization: `Bearer ${env.GROK_WEBHOOK_KEY}` } : {}) },
      body: JSON.stringify({ site: SITE, at: now(), ...payload }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) console.error(`grok webhook answered ${response.status}`);
    return response.ok;
  } catch (error) {
    console.error('grok webhook failed:', error);
    return false;
  }
}

/** Sends the bot's webhook the signals it hasn't heard of, oldest first. Returns how many it was told. */
export async function tellBot(env, h) {
  const { results } = await env.DB.prepare(`SELECT * FROM signals WHERE told_at IS NULL AND confirmed_at IS NOT NULL ORDER BY id LIMIT ?`).bind(TELL_AT_ONCE).all();
  if (!results.length) return 0;
  // With no webhook set there is nobody to wake: the bot still finds them with `signals`.
  const took = env.GROK_WEBHOOK_URL ? await wakeBot(env, h, { signals: results.map(shown) }) : true;
  // One the webhook wouldn't take is tried again on the next run, until it is too old to matter.
  const stale = hoursAgo(STALE_HOURS);
  const told = took ? results : results.filter((row) => row.created_at < stale);
  if (told.length) {
    const at = now();
    await env.DB.batch(told.map((row) => env.DB.prepare(`UPDATE signals SET told_at = ? WHERE id = ?`).bind(at, row.id)));
  }
  return took ? results.length : 0;
}

/** The bot's `signals` tool: what the trackers noticed since a time, newest first. */
export async function listSignals(env, args = {}) {
  const since = Number.isNaN(Date.parse(args.since)) ? hoursAgo(24) : new Date(args.since).toISOString();
  const tracker = ['models', 'news'].includes(args.tracker) ? args.tracker : null;
  const { results } = await env.DB.prepare(
    `SELECT * FROM signals WHERE confirmed_at IS NOT NULL AND first_seen_at > ?1 AND (?2 IS NULL OR tracker = ?2) ORDER BY id DESC LIMIT 50`,
  )
    .bind(since, tracker)
    .all();
  return { since, signals: results.map(shown) };
}

/* The cron ---------------------------------------------------------------------- */

/**
 * Runs each tracker, keeps what it found and tells the bot. One tracker
 * failing doesn't stop the other. Returns { models, news, told }: how many
 * new rows each handed in (or its error), and how many the bot was told.
 */
export async function runTrackers(env, h, trackers = TRACKERS) {
  const off = new Set(String(env.TRACK_OFF ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const names = Object.keys(trackers).filter((name) => !off.has(name));
  const results = await Promise.allSettled(
    names.map(async (name) => {
      const t = {
        fetcher: h.fetcher,
        getState: (key) => getState(env, `${name}:${key}`),
        setState: (key, value) => setState(env, `${name}:${key}`, value),
        announce: (ids) => announce(env, ids),
        confirm: (refs) => confirm(env, name, refs),
        withdraw: (refs) => withdraw(env, name, refs),
      };
      return recordSignals(env, h, name, await trackers[name](env, t));
    }),
  );
  const out = {};
  results.forEach((result, i) => {
    if (result.status === 'rejected') console.error(`tracker ${names[i]} failed:`, result.reason);
    out[names[i]] = result.status === 'fulfilled' ? result.value : { error: String(result.reason?.message ?? result.reason) };
  });
  out.told = await tellBot(env, h);
  return out;
}
