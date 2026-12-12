// The models tracker: ids that appear in, or leave, the labs' API model lists.
// Run every 2 minutes by worker/signals.js, which says what `t` holds and what
// a row looks like.
//
// Sources (Anthropic, OpenAI, Google, xAI, Meta and Mistral only):
//   openai       api.openai.com/v1/models                    every run   TRACK_OPENAI_KEY
//   gemini       generativelanguage.googleapis.com/v1beta/models  every run   TRACK_GEMINI_KEY
//   xai          api.x.ai/v1/models                          every run   TRACK_XAI_KEY
//   anthropic    api.anthropic.com/v1/models                 every run   TRACK_ANTHROPIC_KEY
//   openrouter   openrouter.ai/api/v1/models                 ~6 minutes  no key; our labs' prefixes only
//   huggingface  huggingface.co/api/models?author=<org>      ~10 minutes no key; one list per org
// A source whose key isn't set is skipped quietly.
//
// How an id becomes a row:
//   - The first look at a source records its list and says nothing.
//   - An id that wasn't there is returned as `model_new` with `confirmed: false`,
//     and confirmed on that source's next poll if it is still listed. One that
//     was pulled straight back is withdrawn, and the bot never hears of it.
//   - An id that was there and is gone is returned as `model_gone`, kept back
//     the same way until the next poll agrees.
//   - One row per source, lab and poll, listing every id:
//       data: { ids, source, text, listed_at }
//     `text` is true when one of the ids is a model that writes text (by its
//     name: not embeddings, speech, image, video, moderation, realtime audio).
//   - `sighting` is true unless every id is a model the benchmark already knows
//     (bench.config.mjs). The news tracker clears it when the lab announces one.
//   - The same model on a second source within 7 days isn't reported again, and
//     OpenRouter or Hugging Face catching up with a lab's own list isn't reported.
//   - A source that fails (timeout, 401, 429, 5xx, a body of the wrong shape, a
//     list that lost a fifth of its ids at once) is skipped for the run and its
//     list is left alone: a failure is never read as "every id is gone".
//
// Its notes (signal_state, under "models:"):
//   health          { <source>: { asked, ok, n, error? } }  one write per run
//   list:<source>   { ids, pending: [{ ref, kind, ids }], shrunk? }  written when it changes
//   seen            { new: { <stem>: [source, ms] }, gone: { … } }  for the 7-day rule

import { models, retiredModels, upcomingModels } from '../bench.config.mjs';
import { stems } from './signals.js';

const MINUTE = 60_000;
const TIMEOUT = 12_000;
/** A second source isn't told about a model the first reported within this long. */
export const REPEAT_DAYS = 7;
// The cron's own two minutes aren't exact: a source is due a little early rather than a run late.
const SLACK = 30_000;
// A list that loses this share of its ids at once (and more than a handful) is taken for a broken answer…
const SHRINK_SHARE = 0.2;
const SHRINK_MIN = 5;
// …unless it says so this many polls running: then it is the new list, with no rows.
const SHRINK_ACCEPT = 3;
// Hugging Face shows only an org's newest models: what it has shown before is remembered up to this many.
const WINDOW_KEEP = 400;
const HF_LIMIT = 100;

const OPENROUTER_LABS = {
  'openai/': 'OpenAI',
  'anthropic/': 'Anthropic',
  'google/': 'Google',
  'x-ai/': 'xAI',
  'meta-llama/': 'Meta',
  'meta/': 'Meta',
  'mistralai/': 'Mistral',
};
const HF_ORGS = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'xai-org': 'xAI', 'meta-llama': 'Meta', mistralai: 'Mistral' };

class Skip extends Error {}

async function json(t, url, headers = {}) {
  const response = await t.fetcher(url, { headers: { Accept: 'application/json', 'User-Agent': 'vectorbench-tracker', ...headers }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!response.ok) throw new Skip(`HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Skip('not JSON');
  }
}

/** The ids in a list of objects, or a Skip when it isn't one. */
function idsIn(list, field = 'id') {
  if (!Array.isArray(list)) throw new Skip('not a list');
  const ids = list.map((one) => one?.[field]);
  if (ids.some((id) => typeof id !== 'string' || !id)) throw new Skip('an entry has no id');
  return ids;
}

const bearer = (key) => ({ Authorization: `Bearer ${key}` });

/** Each source: how often it is asked, whether it can be, and how its ids are read. */
const SOURCES = [
  {
    name: 'openai',
    direct: true,
    every: 0,
    on: (env) => env.TRACK_OPENAI_KEY,
    lab: () => 'OpenAI',
    list: async (env, t) => idsIn((await json(t, 'https://api.openai.com/v1/models', bearer(env.TRACK_OPENAI_KEY))).data),
  },
  {
    name: 'gemini',
    direct: true,
    every: 0,
    on: (env) => env.TRACK_GEMINI_KEY,
    lab: () => 'Google',
    list: async (env, t) => {
      const ids = [];
      let page = '';
      for (let i = 0; i < 5; i++) {
        const body = await json(t, `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, {
          'x-goog-api-key': env.TRACK_GEMINI_KEY,
        });
        ids.push(...idsIn(body.models, 'name').map((name) => name.replace(/^models\//, '')));
        page = body.nextPageToken;
        if (!page) return ids;
      }
      throw new Skip('more pages than expected');
    },
  },
  {
    name: 'xai',
    direct: true,
    every: 0,
    on: (env) => env.TRACK_XAI_KEY,
    lab: () => 'xAI',
    list: async (env, t) => idsIn((await json(t, 'https://api.x.ai/v1/models', bearer(env.TRACK_XAI_KEY))).data),
  },
  {
    name: 'anthropic',
    direct: true,
    every: 0,
    on: (env) => env.TRACK_ANTHROPIC_KEY,
    lab: () => 'Anthropic',
    list: async (env, t) => {
      const ids = [];
      let after = '';
      for (let i = 0; i < 3; i++) {
        const body = await json(t, `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, {
          'x-api-key': env.TRACK_ANTHROPIC_KEY,
          'anthropic-version': '2023-06-01',
        });
        ids.push(...idsIn(body.data));
        if (!body.has_more) return ids;
        after = body.last_id;
        if (!after) throw new Skip('more pages but no last_id');
      }
      throw new Skip('more pages than expected');
    },
  },
  {
    name: 'openrouter',
    every: 6 * MINUTE,
    on: () => true,
    lab: (id) => OPENROUTER_LABS[id.slice(0, id.indexOf('/') + 1)],
    link: (id) => `https://openrouter.ai/${id}`,
    list: async (_env, t) => {
      const all = idsIn((await json(t, 'https://openrouter.ai/api/v1/models')).data);
      // An answer this short isn't the catalogue. ":free", ":batch" and the like are the same model.
      if (all.length < 20) throw new Skip(`only ${all.length} models`);
      return all.map((id) => id.split(':')[0]).filter((id) => OPENROUTER_LABS[id.slice(0, id.indexOf('/') + 1)]);
    },
  },
  ...Object.entries(HF_ORGS).map(([org, lab]) => ({
    name: `huggingface:${org}`,
    source: 'huggingface',
    every: 10 * MINUTE,
    // Only the newest are shown, so an id no longer shown hasn't necessarily gone.
    window: true,
    mayBeEmpty: true,
    on: () => true,
    lab: () => lab,
    link: (id) => `https://huggingface.co/${id}`,
    list: async (_env, t) =>
      idsIn(await json(t, `https://huggingface.co/api/models?author=${org}&sort=createdAt&direction=-1&limit=${HF_LIMIT}`)).filter((id) => id.toLowerCase().startsWith(`${org}/`)),
  })),
];

/* What an id is --------------------------------------------------------------- */

const NOT_TEXT =
  /embed|tts|whisper|transcri|speech|audio|voice|realtime|(?<![a-z])live(?![a-z])|image|imagen|imagine|banana|dall-e|sora|veo|video|genie|lyria|music|magenta|moderation|guard|safeguard|privacy-filter|rerank|(?<![a-z])ocr(?![a-z])|(?<![a-z])aqa(?![a-z])|robotics|diffusion|(?<![a-z])sam\d|(?<![a-z])clip(?![a-z])|siglip|dino|wav2vec|encodec/;

/** Whether the id reads as a model that writes text. */
export const writesText = (id) => !NOT_TEXT.test(String(id).toLowerCase());

/** The names an id is compared by across sources: its stems, with "5.5" and "5-5" the same. */
const keys = (id) => stems(String(id).split(':')[0]).map((stem) => stem.replace(/[._]/g, '-'));

let known;

/** Whether the benchmark already knows the model (bench.config.mjs), whatever date its id carries. */
export function isKnown(id) {
  known ??= new Set([...models, ...retiredModels, ...upcomingModels].flatMap((one) => keys(one.model)));
  return keys(id).some((key) => known.has(key));
}

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** A row's key: the same for the same source, kind and set of ids. */
function refOf(source, kind, ids) {
  const joined = [...ids].sort().join(',');
  return `${source}:${kind}:${joined.length > 240 ? `${joined.slice(0, 200)}…${ids.length}:${hash(joined)}` : joined}`;
}

function rowOf(src, kind, lab, ids, at, confirmed) {
  const source = src.source ?? src.name;
  const row = {
    kind: kind === 'new' ? 'model_new' : 'model_gone',
    lab,
    subject: ids.join(', '),
    ref: refOf(src.name, kind, ids),
    data: { ids, source, text: ids.some(writesText), listed_at: new Date(at).toISOString() },
    sighting: kind === 'new' && !ids.every(isKnown),
    confirmed,
  };
  if (kind === 'new' && src.link) row.url = src.link(ids[0]);
  return row;
}

const byLab = (src, ids) => {
  const labs = new Map();
  for (const id of ids) {
    const lab = src.lab(id);
    if (lab) labs.set(lab, [...(labs.get(lab) ?? []), id]);
  }
  return [...labs];
};

/* One source's list against what it showed last time ----------------------------- */

/**
 * Compares a source's list with its notes. Returns the rows to hand in, the
 * refs to confirm and withdraw, and the notes to keep (null when unchanged).
 */
function compare(src, state, listed, seen, direct, at) {
  const now = new Set(listed);
  if (!state) return { rows: [], confirm: [], withdraw: [], next: { ids: [...now], pending: [] } };

  const before = new Set(state.ids ?? []);
  const pending = state.pending ?? [];
  const waiting = { new: new Set(pending.filter((p) => p.kind === 'new').flatMap((p) => p.ids)), gone: new Set(pending.filter((p) => p.kind === 'gone').flatMap((p) => p.ids)) };

  // Ids that were listed and aren't, leaving aside the ones still kept back as new (settled below).
  const left = src.window ? [] : [...before].filter((id) => !now.has(id) && !waiting.new.has(id));
  if (left.length > SHRINK_MIN && left.length > before.size * SHRINK_SHARE) {
    const shrunk = (state.shrunk ?? 0) + 1;
    // Three polls agree: it is the list now. Too many to be news, so nothing is said.
    if (shrunk >= SHRINK_ACCEPT) return { rows: [], confirm: [], withdraw: pending.map((p) => p.ref), next: { ids: [...now], pending: [] } };
    return { rows: [], confirm: [], withdraw: [], next: { ...state, shrunk }, error: `the list lost ${left.length} of ${before.size} ids` };
  }

  const rows = [];
  const confirm = [];
  const withdraw = [];
  const next = [];

  // What was kept back last time: still so, or not.
  for (const p of pending) {
    const holds = p.ids.filter((id) => (p.kind === 'new' ? now.has(id) : !now.has(id)));
    if (holds.length === p.ids.length) confirm.push(p.ref);
    else {
      withdraw.push(p.ref);
      // Part of it held: that part is told now, as its own row.
      for (const [lab, ids] of byLab(src, holds)) rows.push(rowOf(src, p.kind, lab, ids, at, true));
    }
  }

  const fresh = (kind, ids) => {
    // Another source said so within the week: once is enough. And a model the lab's own list
    // already had (or still has) isn't news for arriving at, or leaving, a reseller.
    const own = kind === 'new' ? direct.before : direct.now;
    const untold = ids.filter((id) => !keys(id).some((key) => (seen[kind][key] && seen[kind][key][0] !== (src.source ?? src.name)) || (!src.direct && own.has(key))));
    for (const [lab, group] of byLab(src, untold)) {
      const row = rowOf(src, kind, lab, group, at, false);
      rows.push(row);
      next.push({ ref: row.ref, kind, ids: group });
    }
    for (const id of untold) for (const key of keys(id)) seen[kind][key] = [src.source ?? src.name, at];
  };
  fresh('new', [...now].filter((id) => !before.has(id) && !waiting.gone.has(id)));
  fresh('gone', left.filter((id) => !waiting.gone.has(id)));

  // A window remembers what it has shown, but not an id that was pulled before anyone was told.
  const ids = src.window ? [...new Set([...now, ...[...before].filter((id) => !waiting.new.has(id))])].slice(0, WINDOW_KEEP) : [...now];
  const same = !pending.length && !next.length && !state.shrunk && ids.length === before.size && ids.every((id) => before.has(id));
  return { rows, confirm, withdraw, next: same ? null : { ids, pending: next } };
}

/* The run ------------------------------------------------------------------------ */

export async function check(env, t, at = Date.now()) {
  const health = (await t.getState('health')) ?? {};
  const due = SOURCES.filter((src) => src.on(env) && !(health[src.name]?.asked > at - src.every + SLACK));
  if (!due.length) return [];

  const answers = await Promise.all(
    due.map(async (src) => {
      try {
        const ids = [...new Set(await src.list(env, t))];
        if (!ids.length && !src.mayBeEmpty) throw new Skip('an empty list');
        return { ids };
      } catch (error) {
        if (!(error instanceof Skip)) console.error(`models tracker: ${src.name} failed:`, error?.message ?? error);
        return { error: String(error?.message ?? error).slice(0, 200) };
      }
    }),
  );

  const seen = { new: {}, gone: {}, ...(await t.getState('seen')) };
  const old = at - REPEAT_DAYS * 86_400_000;
  for (const kind of ['new', 'gone']) for (const [key, [, when]] of Object.entries(seen[kind])) if (when < old) delete seen[kind][key];
  const seenBefore = JSON.stringify(seen);

  // What the labs' own lists held before this run, and hold now, by the names ids are compared by.
  const direct = { before: new Set(), now: new Set() };
  const rows = [];
  // In the order above, so a lab's own list is the one that reports a model OpenRouter also has.
  for (const [i, src] of due.entries()) {
    const answer = answers[i];
    health[src.name] = { asked: at, ok: !answer.error, n: answer.ids?.length ?? health[src.name]?.n ?? null, ...(answer.error ? { error: answer.error } : {}) };
    const state = await t.getState(`list:${src.name}`);
    if (answer.error) {
      // Its last list still counts as what the lab has.
      if (src.direct) for (const id of state?.ids ?? []) for (const key of keys(id)) (direct.before.add(key), direct.now.add(key));
      continue;
    }
    const out = compare(src, state, answer.ids, seen, direct, at);
    if (src.direct) {
      for (const id of state?.ids ?? []) for (const key of keys(id)) direct.before.add(key);
      for (const id of answer.ids) for (const key of keys(id)) direct.now.add(key);
    }
    if (out.error) Object.assign(health[src.name], { ok: false, error: out.error });
    if (out.withdraw.length) await t.withdraw(out.withdraw);
    if (out.confirm.length) await t.confirm(out.confirm);
    if (out.next) await t.setState(`list:${src.name}`, out.next);
    rows.push(...out.rows);
  }

  if (JSON.stringify(seen) !== seenBefore) await t.setState('seen', seen);
  await t.setState('health', health);
  return rows;
}
