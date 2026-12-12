// Grok Bot's way into the site: a small MCP server at POST /mcp.
//
// xAI's Grok Bot runs @VectorBench on X (outreach/grok-bot/): it decides what
// to post and when. It reads X itself; from us it takes the standings (and how
// they moved), what happened on the site, links to drawings, and a way to
// post. Every post it makes is an x_posts row with author 'grok', so /dash
// shows its history and the drafts it held for the owner.
//
// The bot's key is the BOT_TOKEN secret, sent as a Bearer token. Without it
// /mcp is the same 404 as any address that doesn't exist.
//
// What the server holds the bot to, whatever its instructions say:
//   - BOT_DAILY_POSTS posts a UTC day (12), BOT_DAILY_LINKS of them with a link (1):
//     X charges $0.20 for a post with a link against $0.015 without. Since 10 Dec
//     2026 a link is kept for a major release: the post has to name a model that
//     reached a lab's API list or our board in the last RELEASE_DAYS (7), or it is
//     refused and the bot posts it without the link. BOT_LINKS_ANY=1 lifts that.
//   - BOT_DAILY_REPOSTS reposts a UTC day (4), $0.015 each, never our own posts
//   - BOT_DAILY_FOLLOWS follows a UTC day (10), each account once (table
//     bot_follows): a steady few in our field, never a follow spree
//   - a reply to someone else's post, any quote, or a post naming an account
//     outside MENTIONS_OK is never sent: it waits on /dash as a draft for the
//     owner (no email: he manages them on /dash). X's API on our pay-per-use plan
//     refuses replies to posts that don't mention us, and all quotes, and its
//     rules want a person behind replies; so he posts those in X's composer
//   - a held reply the owner hasn't sent within REPLY_HOURS (3) is dismissed
//     by the cron: a late reply under a fast-moving post reaches nobody
//   - a reply under a post that @-names VectorBench goes out at once: X's API
//     takes those, and its rules allow answering someone who addressed us
//   - a post naming a model id the lab hasn't announced (a sighting, found by
//     the models tracker: worker/signals.js) goes out at once since 10 Dec
//     2026. With BOT_HOLD_SIGHTINGS=1 it waits on /dash as before, and is
//     dismissed after SIGHTING_HOURS (6). A post that links a lab's own page
//     the news tracker reported is a summary of what the lab said, and goes out
//
// Streamable HTTP transport, JSON responses only (no SSE): initialize, ping,
// tools/list, tools/call. Notifications get 202.

import { deliver, handLink, onePost, readText } from './dash.js';
import { notifyOwner } from './push.js';
import site from '../site.config.mjs';
import { RELEASE_DAYS, listSignals, officialLinked, releaseNamed, sightingNamed, wakeBot } from './signals.js';
import { fetchPost, parsePostUrl } from './xpost.js';
import { POST_LIMIT, XError, followUser, getMe, getUser, repostPost, weightedLength, xKeys } from './xsend.js';

const PROTOCOL = '2025-06-18';
const SITE = 'https://vectorbench.ai';
const DAILY_POSTS = 12;
const DAILY_LINKS = 1;
const DAILY_REPOSTS = 4;
const DAILY_FOLLOWS = 10;
// Replies to other people's posts drafted for the owner a UTC day: a few, under posts that are taking off.
const DAILY_REPLIES = 3;
const REPLY_HOURS = 3;
// A held post about a model id the lab hasn't announced: by then it is announced, gone, or old.
const SIGHTING_HOURS = 6;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const BOARD_DAYS = 40; // daily copies of the standings kept for `standings` compare_days

// Accounts a post may tag without the owner looking first: the labs whose
// models we rank, and the places their models are served. Lower case.
export const MENTIONS_OK = new Set(
  [
    'VectorBench', 'OpenAI', 'OpenAIDevs', 'AnthropicAI', 'claudeai', 'GoogleDeepMind', 'GoogleAI', 'GeminiApp', 'googleaidevs',
    'xai', 'grok', 'Alibaba_Qwen', 'Kimi_Moonshot', 'AIatMeta', 'MistralAI', 'deepseek_ai', 'Zai_org', 'MiniMax__AI', 'OpenRouterAI',
  ].map((h) => h.toLowerCase()),
);

const now = () => new Date().toISOString();
const dayStart = () => `${now().slice(0, 10)}T00:00:00.000Z`;
const LINK = /https?:\/\/\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|ai|org|net|io|dev|co|app|gg)(?:\/\S*)?/i;

export const hasLink = (text) => LINK.test(String(text ?? ''));

/** The @handles a post names, lower case. */
export function mentions(text) {
  // As twitter-text reads it: ＠ is @; a handle counts after the start, after a character
  // outside [A-Za-z0-9_!#$%&*@], or after RT (optionally RT:) that starts the text or
  // follows a character outside [A-Za-z0-9_+~.-]. So me@home.com is not a mention.
  const s = String(text ?? '').replace(/\uFF20/g, '@');
  const out = [];
  for (const m of s.matchAll(/@(\w{1,15})/g)) {
    const before = s.slice(0, m.index);
    if (!before || !/[A-Za-z0-9_!#$%&*@]$/.test(before) || /(?:^|[^A-Za-z0-9_+~.-])RT:?$/i.test(before)) out.push(m[1].toLowerCase());
  }
  return out;
}

async function sameText(a, b) {
  const digest = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/* Tools -------------------------------------------------------------------- */

const TOOLS = [
  {
    name: 'standings',
    description: [
      'The live VectorBench leaderboard: each ranked model with rating, 95% interval (low/high), rank (models whose intervals overlap share a rank), votes and win/loss/tie counts; provisional models have too few votes to rank. Take every number you post from here, fetched just before posting.',
      'With compare_days, each model also gets `change` against the standings saved that many days ago (rating and votes gained, rank then), and `compared_with` says which day; if the votes were reset in between, `compared_with.reset` is true and there is no change to report.',
      '`sponsors` names the sponsors to credit in the weekly results post (empty: there are none).',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: { compare_days: { type: 'integer', minimum: 1, maximum: 30, description: 'compare with the standings this many days ago, e.g. 7 for the week' } },
      additionalProperties: false,
    },
  },
  {
    name: 'events',
    description:
      "What happened on the site since a time: 'joined' (a model entered the arena), 'ranked' (a model got enough votes for its first rank), 'leader' (who holds rank 1 changed). Newest first, at most 50.",
    inputSchema: { type: 'object', properties: { since: { type: 'string', description: 'ISO 8601 time; default 24 hours ago' } }, additionalProperties: false },
  },
  {
    name: 'signals',
    description: [
      "What the site's trackers noticed outside the site since a time, newest first, at most 50. Your routine webhook carries the same rows as `signals` when they are found.",
      "kind 'model_new': model ids that appeared in a lab's API model list (`ids`); 'model_gone': ids that left it; 'announcement': a new entry on a lab's changelog, release notes or news page (`subject` is its title, `url` the page).",
      '`sighting: true` means the lab has not announced that model: write it only as a sighting (the id, the lab, the time it appeared, no announcement yet, it may not be callable). The server holds any post naming it for the owner.',
      "An announcement can be posted at once as a short summary with its `url`: that is the lab's own page, so nothing about it waits for the owner.",
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: { since: { type: 'string', description: 'ISO 8601 time; default 24 hours ago' }, tracker: { type: 'string', enum: ['models', 'news'], description: 'only one tracker\'s signals' } },
      additionalProperties: false,
    },
  },
  {
    name: 'drawings',
    description:
      "A model's live SVGs: the prompt, a share link (vectorbench.ai/s/<code>, whose preview card shows the SVG and the model's name) and the card picture's URL to attach to a post. Never use these for the Battle Room's anonymous pairs.",
    inputSchema: { type: 'object', properties: { model: { type: 'string', description: "model id from standings, e.g. 'claude-fable-5-2'" } }, required: ['model'], additionalProperties: false },
  },
  {
    name: 'recent_posts',
    description:
      "@VectorBench's latest posts and your drafts (sent, failed, waiting for the owner, dismissed), newest first, so you don't repeat yourself. For a held draft the owner dealt with: `drafted` is what you wrote when he changed the words before sending (learn his voice from the difference), and a dismissed one he passed on or let expire. `under` is the post a reply or quote answers.",
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false },
  },
  {
    name: 'post',
    description: [
      'Posts on X as @VectorBench.',
      `Limits: ${DAILY_POSTS} posts a UTC day, at most ${DAILY_LINKS} of them with a link, and a link only on a post about a major release: it has to name a model newly on a lab's API or our board (a link costs 13x more on X's API; everything else goes without one, with the picture, and vectorbench.ai is in the profile).`,
      'To make a thread, reply_to_url one of our own sent posts: that goes out.',
      'A reply under a post that @-names VectorBench goes out too, as one of the day\'s posts. A reply to anyone else\'s post, any quote (quote_url), or a post that @-names an account other than the labs is NOT sent: it is saved as a draft for the owner, who posts it by hand in X\'s composer (X\'s API on our plan refuses those replies and all quotes) or dismisses it. Held drafts don\'t count against the daily limit. The result says which happened.',
      'A sighting (a model id from the signals tool that the lab hasn\'t announced) goes out at once, like any post of our own: post it within minutes, in the plain wording the instructions give.',
      'Up to 4 images: the card URLs from the drawings tool, or https://vectorbench.ai/og.png (the site\'s own picture, which names no model; left off a post that links another site\'s page, whose own preview X shows). Held replies go without pictures.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: `the post; ${POST_LIMIT} characters as X counts them unless the account has Premium` },
        image_urls: { type: 'array', items: { type: 'string' }, maxItems: MAX_IMAGES },
        quote_url: { type: 'string', description: 'an x.com/<handle>/status/<id> link to quote: always held for the owner to post by hand' },
        reply_to_url: { type: 'string', description: 'an x.com/<handle>/status/<id> link to reply to: our own sent post continues a thread; anyone else\'s goes to the owner as a draft' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'repost',
    description: [
      `Reposts someone else's post on @VectorBench (X's plain repost, no words of ours). Goes out at once. Up to ${DAILY_REPOSTS} a UTC day, apart from the post limit.`,
      "For a lab's own launch post of a model we rank or could rank (then post ours with the SVG), or a post that features VectorBench or our SVGs. Never our own posts, rumors, politics, or the same post twice.",
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'the x.com/<handle>/status/<id> link of the post to repost' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'follow',
    description: [
      `Follows an account from @VectorBench. Goes out at once. Up to ${DAILY_FOLLOWS} a UTC day, each account once.`,
      'For accounts in our field worth having in our timeline: people who track model leaks, API sightings and release signals; benchmark and eval makers and the people who post their results; labs; creators whose posts we reply to.',
      'Never to get a follow back, never a burst of follows, never politics, giveaways, crypto or engagement bait.',
      'Without handle it lists the accounts already followed this way, newest first.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'the account, with or without the @' },
        reason: { type: 'string', description: 'one line on why: e.g. "tracks API model ids", "runs a benchmark"' },
      },
      additionalProperties: false,
    },
  },
];

class ToolError extends Error {}

// How a held sighting's reason starts in x_posts.source_text: expireReplies finds them by it.
const SIGHTING = 'a sighting of an unannounced model';

/** The sponsors inside their dates today (site.config.mjs), by name. */
export function activeSponsors(list = site.sponsors, today = now().slice(0, 10)) {
  return (Array.isArray(list) ? list : []).filter((s) => s?.name && (!s.from || String(s.from) <= today) && (!s.until || today <= String(s.until))).map((s) => String(s.name));
}

const dayBefore = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const roundFrom = async (env) => (await env.DB.prepare(`SELECT value FROM meta WHERE key = 'round_from'`).first())?.value ?? '';

export async function standings(env, h, args = {}) {
  const board = await h.leaderboard(env);
  if (board.locked) return { locked: true, note: 'The leaderboard opens once enough votes are in.', ...board };
  const models = board.models.map(({ id, name, provider, rank, rating, low, high, votes, wins, losses, ties, provisional }) => ({ id, name, provider, rank, rating, low, high, votes, wins, losses, ties, provisional }));
  const out = { url: `${SITE}/leaderboard`, updatedAt: board.updatedAt, votes: board.votes, provisionalBelow: board.provisionalBelow, waitingForVotes: board.waiting, sponsors: activeSponsors(), models };
  const days = Math.trunc(Number(args.compare_days));
  if (!(days >= 1 && days <= 30)) return out;
  // The newest saved day at or before the one asked for; failing that, the oldest there is.
  const target = `board:${dayBefore(days)}`;
  const row =
    (await env.DB.prepare(`SELECT key, value FROM meta WHERE key LIKE 'board:%' AND key <= ? ORDER BY key DESC LIMIT 1`).bind(target).first()) ??
    (await env.DB.prepare(`SELECT key, value FROM meta WHERE key LIKE 'board:%' ORDER BY key LIMIT 1`).first());
  if (!row) return { ...out, compared_with: null, note: 'No earlier standings are saved yet.' };
  const then = JSON.parse(row.value);
  const reset = (then.round ?? '') !== (await roundFrom(env)) || then.votes > board.votes;
  out.compared_with = { day: row.key.slice(6), votes: then.votes, reset };
  if (row.key > target) out.note = `Nothing saved from ${days} days ago; this compares with the oldest day there is.`;
  if (reset) return { ...out, note: 'The votes were reset since then (a new round of SVGs), so the ratings can’t be compared.' };
  const before = new Map(then.models.map((m) => [m.id, m]));
  for (const m of models) {
    const was = before.get(m.id);
    m.change = was ? { rating: Math.round((m.rating - was.rating) * 10) / 10, votes: m.votes - was.votes, rank_then: was.provisional ? null : was.rank } : { new: true };
  }
  return out;
}

async function events(env, args) {
  const since = Number.isNaN(Date.parse(args.since)) ? new Date(Date.now() - 86400000).toISOString() : new Date(args.since).toISOString();
  const { results } = await env.DB.prepare(`SELECT kind, data, created_at FROM bot_events WHERE created_at > ? ORDER BY created_at DESC LIMIT 50`).bind(since).all();
  return { since, events: results.map((row) => ({ kind: row.kind, at: row.created_at, ...JSON.parse(row.data) })) };
}

async function drawings(env, h, args) {
  const model = String(args.model ?? '');
  const row = await env.DB.prepare(`SELECT id, name FROM models WHERE id = ?`).bind(model).first();
  if (!row) throw new ToolError(`No model "${model}". Use an id from standings.`);
  const { results } = await env.DB.prepare(
    `SELECT e.id, p.id AS prompt_id, p.text FROM entries e JOIN prompts p ON p.id = e.prompt_id
     WHERE e.model_id = ? AND e.status = 'live' AND p.active = 1 ORDER BY p.id LIMIT 60`,
  )
    .bind(model)
    .all();
  const codes = await h.shareCodes(env, results.map((r) => r.id));
  return {
    model: row.name,
    drawings: results
      .filter((r) => codes.has(r.id))
      .map((r) => ({ prompt: r.prompt_id, asked: r.text, link: `${SITE}/s/${codes.get(r.id)}`, card: `${SITE}/api/share/card/${codes.get(r.id)}.png` })),
  };
}

async function recentPosts(env, args) {
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(args.limit)) || 20));
  const { results } = await env.DB.prepare(
    `SELECT status, text, draft_text, under_text, author, reply_to, source_url, x_url, error, created_at, sent_at FROM x_posts
     WHERE status <> 'dismissed' OR author = 'grok' ORDER BY COALESCE(sent_at, created_at) DESC LIMIT ?`,
  )
    .bind(limit)
    .all();
  return {
    posts: results.map(({ draft_text, under_text, ...r }) => ({
      ...r,
      author: r.author ?? 'owner',
      ...(draft_text && draft_text !== r.text ? { drafted: draft_text } : {}),
      ...(under_text ? { under: under_text } : {}),
    })),
  };
}

// Only our own share pictures (the route's pattern in worker/index.js) and the
// site's own preview picture, so a steered bot can't make the Worker fetch
// arbitrary addresses or attach arbitrary files.
const OWN_PICTURE = /^https:\/\/vectorbench\.ai\/(?:api\/share\/(?:card\/)?[0-9a-z-]{6,80}\.png|og\.png)$/;

/** Fetches the pictures before anything is written, so a bad link costs nothing. */
async function images(env, h, urls) {
  // Through the SELF binding where there is one: over the network the Worker can't reach its own domain.
  const get = env.SELF ? (url, init) => env.SELF.fetch(new Request(url, init)) : h.fetcher;
  const out = [];
  for (const raw of (Array.isArray(urls) ? urls : []).slice(0, MAX_IMAGES)) {
    const url = String(raw ?? '');
    if (!/^https:\/\/\S{4,500}$/.test(url)) throw new ToolError(`Not an https link: ${url.slice(0, 80)}`);
    if (!OWN_PICTURE.test(url)) throw new ToolError(`Only VectorBench's own pictures can be attached (the "card" URLs from the drawings tool, or https://vectorbench.ai/og.png), not ${url.slice(0, 80)}.`);
    let response;
    try {
      response = await get(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch {
      throw new ToolError(`Couldn't fetch ${url}.`);
    }
    const type = (response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
    if (response.status !== 200 || !IMAGE_TYPES.has(type)) throw new ToolError(`${url} isn't a PNG, JPEG, GIF or WebP picture (${response.status}, ${type || 'no type'}).`);
    const declared = Number(response.headers.get('Content-Length'));
    if (declared > MAX_IMAGE_BYTES) throw new ToolError(`${url} is over 5 MB.`);
    const bytes = await response.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) throw new ToolError(`${url} is empty or over 5 MB.`);
    out.push({ bytes, type, name: url.split('/').pop().replace(/[^\w. -]/g, '').slice(0, 80) || 'image' });
  }
  return out;
}

/** Takes one of today's slots under meta[key] ('YYYY-MM-DD:n', UTC) in a single statement; false when none is left. */
async function reserve(env, key, max) {
  const day = now().slice(0, 10);
  await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, '0000-00-00:0')`).bind(key).run();
  const done = await env.DB.prepare(
    `UPDATE meta SET value = ?1 || ':' || (CASE WHEN substr(value, 1, 10) = ?1 THEN CAST(substr(value, 12) AS INTEGER) ELSE 0 END + 1)
     WHERE key = ?2 AND (substr(value, 1, 10) != ?1 OR CAST(substr(value, 12) AS INTEGER) < ?3)`,
  )
    .bind(day, key, max)
    .run();
  return done.meta.changes === 1;
}

async function post(env, h, args) {
  let text;
  try {
    text = readText(h, args.text);
  } catch (error) {
    throw new ToolError(error.message);
  }
  const limit = Number(env.X_POST_LIMIT) || POST_LIMIT;
  const length = weightedLength(text);
  if (length > limit) throw new ToolError(`That's ${length} characters as X counts them; the limit is ${limit}.`);
  const quoted = args.quote_url ? parsePostUrl(args.quote_url) : null;
  if (args.quote_url && !quoted) throw new ToolError('quote_url has to be an x.com/<handle>/status/<id> link.');
  const reply = args.reply_to_url ? parsePostUrl(args.reply_to_url) : null;
  if (args.reply_to_url && !reply) throw new ToolError('reply_to_url has to be an x.com/<handle>/status/<id> link.');
  if (quoted && reply) throw new ToolError('A post can quote or reply, not both.');

  const extra = String(env.BOT_MENTIONS ?? '').split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
  const unknown = mentions(text).filter((m) => !MENTIONS_OK.has(m) && !extra.includes(m));
  // A reply to one of our own sent posts continues a thread; a reply to anyone else waits.
  const ownThread = reply ? Boolean(await env.DB.prepare(`SELECT 1 FROM x_posts WHERE x_id = ? AND status = 'sent'`).bind(reply.id).first()) : false;
  // Every quote waits: X's API on a pay-per-use plan has no quote posts, so the owner posts it in X's composer.
  // A model id the lab hasn't announced goes out only with the owner's say (worker/signals.js),
  // unless the post links the lab's own page about it: a summary of what the lab published isn't a sighting.
  // Held only where BOT_HOLD_SIGHTINGS is '1'. Since 10 Dec 2026 a sighting goes out at once: held ones
  // waited on /dash unseen and were dropped, and a sighting is worth most in its first minutes.
  const sighted = env.BOT_HOLD_SIGHTINGS !== '1' || (await officialLinked(env, text)) ? null : await sightingNamed(env, text);
  // A reply under a post that names @VectorBench is the one reply to someone else X's API takes
  // (and its rules allow: they addressed us), so it goes out at once like a thread of our own.
  const answered = reply && !ownThread ? await fetchPost(reply.url, h.fetcher).then((p) => p, () => null) : null;
  const toUs = Boolean(answered && /(^|[^\w@])@vectorbench(?!\w)/i.test(answered.text ?? ''));
  const hold = reply && !ownThread && !toUs
    ? 'a reply'
    : quoted
      ? `a quote of @${quoted.handle}`
      : unknown.length
        ? `it names ${unknown.map((m) => '@' + m).join(', ')}`
        : sighted
          ? `${SIGHTING} (${sighted})`
          : null;

  // Pictures first: a bad link then costs no slot of today's allowance. A held
  // reply or quote goes out through X's composer, which can't take them.
  // A post that links someone else's page shows that page's own preview on X. The site's
  // picture on top of it would hide the preview and say nothing about the news, so it is
  // left off (a drawing card stays: that is ours to show beside the news).
  const elsewhere = /https?:\/\/(?!(?:www\.)?vectorbench\.ai(?:[/?#\s]|$))\S+/i.test(text);
  const wanted = elsewhere && Array.isArray(args.image_urls) ? args.image_urls.filter((url) => String(url) !== `${SITE}/og.png`) : args.image_urls;
  const pictures = hold && (reply || quoted) ? [] : await images(env, h, wanted);

  if (hold === 'a reply') {
    const maxReplies = Number(env.BOT_DAILY_REPLIES) || DAILY_REPLIES;
    const drafted = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM x_posts WHERE author = 'grok' AND reply_to IS NOT NULL AND source_text LIKE 'Grok Bot held this for you: a reply%' AND created_at >= ?`,
    ).bind(dayStart()).first();
    if (drafted.n >= maxReplies) throw new ToolError(`Today's ${maxReplies} replies to other people's posts are drafted. Nothing was saved; put the time into our own posts, and try again after 00:00 UTC.`);
  }
  if (!hold) {
    const today = await env.DB.prepare(`SELECT text FROM x_posts WHERE author = 'grok' AND status IN ('sent', 'sending') AND created_at >= ? AND COALESCE(source, '') <> 'repost'`).bind(dayStart()).all();
    const maxPosts = Number(env.BOT_DAILY_POSTS) || DAILY_POSTS;
    const maxLinks = Number(env.BOT_DAILY_LINKS) || DAILY_LINKS;
    const postsUsed = new ToolError(`Today's ${maxPosts} posts are used up. Nothing was posted; try after 00:00 UTC.`);
    const linksUsed = new ToolError(`Today's limit of posts with a link (${maxLinks}) is used up. Post it without the link (the picture and profile carry the site), or wait until 00:00 UTC.`);
    if (today.results.length >= maxPosts) throw postsUsed;
    const linked = hasLink(text);
    if (linked && env.BOT_LINKS_ANY !== '1' && !(await releaseNamed(env, text))) {
      throw new ToolError(`Links are kept for major releases: a post may carry one only when it names a model that reached a lab's API or our board in the last ${RELEASE_DAYS} days (signals, events). Nothing was posted. Post this without the link, naming the lab or page in words.`);
    }
    if (linked && today.results.filter((r) => hasLink(r.text)).length >= maxLinks) throw linksUsed;
    // The count above can be passed by parallel requests alike; this reservation is one atomic statement.
    if (!(await reserve(env, 'bot_posts_day', maxPosts))) throw postsUsed;
    if (linked && !(await reserve(env, 'bot_links_day', maxLinks))) throw linksUsed;
  }
  // What a held reply or quote answers, so the owner can judge it without opening X. Best effort.
  const target = hold ? (reply ?? quoted) : null;
  const above = target ? (target === reply && answered ? answered : await fetchPost(target.url, h.fetcher).then((p) => p, () => null)) : null;
  const under = above ? `@${above.handle} (${above.author}): ${above.text}`.slice(0, 1200) : null;
  const id = h.newId();
  const at = now();
  await env.DB.prepare(
    `INSERT INTO x_posts (id, kind, priority, text, draft_text, under_text, quote, source, source_url, source_text, link_source, author, reply_to, created_at, updated_at)
     VALUES (?, 'site', 0, ?, ?, ?, ?, 'grok-bot', ?, ?, 0, 'grok', ?, ?, ?)`,
  )
    .bind(id, text, hold ? text : null, under, quoted ? 1 : 0, quoted?.url ?? reply?.url ?? null, hold ? `Grok Bot held this for you: ${hold}.` : null, reply?.id ?? null, at, at)
    .run();
  if (pictures.length && env.MEDIA) {
    for (const picture of pictures) {
      const mediaId = h.newId();
      await env.MEDIA.put(`x/${mediaId}`, picture.bytes, { httpMetadata: { contentType: picture.type } });
      await env.DB.prepare(`INSERT INTO x_media (id, post_id, type, name, bytes, attached, origin, created_at) VALUES (?, ?, ?, ?, ?, 1, NULL, ?)`)
        .bind(mediaId, id, picture.type, picture.name, picture.bytes.byteLength, now())
        .run();
    }
  }

  if (hold) {
    const expires = reply ? REPLY_HOURS : hold.startsWith(SIGHTING) ? SIGHTING_HOURS : 0;
    const byHand = Boolean(reply || quoted);
    // To the owner's phone (worker/push.js): a tap opens X's composer with it filled in. Best effort.
    await notifyOwner(
      env,
      h.fetcher,
      {
        title: reply ? `Reply to @${reply.handle}${expires ? `, for ${expires} h` : ''}` : quoted ? `Quote of @${quoted.handle}` : 'A post waits for you',
        body: `${text}${under ? `\n\nUnder: ${under.slice(0, 160)}` : ''}`,
        url: byHand ? await handLink(env, h, id) : `${SITE}/dash`,
        tag: id,
      },
      expires || 6,
    ).catch((error) => console.error('owner push failed:', error));
    return {
      status: 'waiting_for_owner',
      why: `Not sent because it is ${hold}. The owner ${byHand ? 'posts it by hand on X from /dash' : 'sends it from /dash'}, or dismisses it.${expires ? ` If it isn't sent within ${expires} hours it is dropped.` : ''}${(args.image_urls ?? []).length && byHand ? ' Pictures were left off: X\'s composer link can\'t carry them.' : ''}`,
    };
  }
  let result;
  try {
    result = await deliver(env, h, await onePost(env, h, id));
  } catch (error) {
    await env.DB.prepare(`UPDATE x_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`).bind(error.message, now(), id).run();
    throw new ToolError(`Not posted: ${error.message}`);
  }
  if (result.error) throw new ToolError(`Not posted: ${result.error}`);
  return { status: 'sent', url: result.post.x_url };
}

/** @VectorBench's X user id, asked of X once and kept (meta 'x_user_id'). */
async function ownUserId(env, h, keys) {
  const row = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'x_user_id'`).first();
  if (row?.value) return row.value;
  const me = await getMe(keys, h.fetcher);
  await env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('x_user_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(me.id).run();
  return me.id;
}

async function repost(env, h, args) {
  const target = parsePostUrl(args.url);
  if (!target) throw new ToolError('url has to be an x.com/<handle>/status/<id> link.');
  if (target.handle.toLowerCase() === 'vectorbench') throw new ToolError('Never repost our own posts.');
  const keys = xKeys(env);
  if (!keys) throw new ToolError('The X API keys aren’t set on the site. Nothing was reposted.');
  const done = await env.DB.prepare(`SELECT 1 FROM x_posts WHERE source = 'repost' AND x_id = ? AND status = 'sent'`).bind(target.id).first();
  if (done) throw new ToolError('We already reposted that post.');
  const max = Number(env.BOT_DAILY_REPOSTS) || DAILY_REPOSTS;
  if (!(await reserve(env, 'bot_reposts_day', max))) throw new ToolError(`Today's ${max} reposts are used up. Nothing was reposted; try after 00:00 UTC.`);
  try {
    await repostPost(keys, await ownUserId(env, h, keys), target.id, h.fetcher);
  } catch (error) {
    if (!(error instanceof XError)) throw error;
    throw new ToolError(`Not reposted: ${error.message}`);
  }
  const at = now();
  await env.DB.prepare(
    `INSERT INTO x_posts (id, kind, priority, status, text, source, source_url, author, x_id, x_url, created_at, updated_at, sent_at)
     VALUES (?, 'site', 0, 'sent', ?, 'repost', ?, 'grok', ?, ?, ?, ?, ?)`,
  )
    .bind(h.newId(), `Reposted @${target.handle}'s post`, target.url, target.id, target.url, at, at, at)
    .run();
  return { status: 'reposted', url: target.url };
}

async function follow(env, h, args) {
  if (args.handle === undefined) {
    const { results } = await env.DB.prepare(`SELECT handle, reason, status, created_at FROM bot_follows ORDER BY created_at DESC LIMIT 200`).all();
    return { following: results };
  }
  const handle = String(args.handle).trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new ToolError('handle has to be an X handle: letters, digits and _, at most 15.');
  if (handle.toLowerCase() === 'vectorbench') throw new ToolError('That is our own account.');
  const reason = String(args.reason ?? '').trim().slice(0, 200);
  if (!reason) throw new ToolError('Say in reason why this account is worth following.');
  const done = await env.DB.prepare(`SELECT 1 FROM bot_follows WHERE handle = ?`).bind(handle.toLowerCase()).first();
  if (done) throw new ToolError(`We already follow @${handle}.`);
  const keys = xKeys(env);
  if (!keys) throw new ToolError('The X API keys aren’t set on the site. Nobody was followed.');
  const max = Number(env.BOT_DAILY_FOLLOWS) || DAILY_FOLLOWS;
  if (!(await reserve(env, 'bot_follows_day', max))) throw new ToolError(`Today's ${max} follows are used up. Try after 00:00 UTC.`);
  let user, status;
  try {
    user = await getUser(keys, handle, h.fetcher);
    status = await followUser(keys, await ownUserId(env, h, keys), user.id, h.fetcher);
  } catch (error) {
    if (!(error instanceof XError)) throw error;
    throw new ToolError(`Not followed: ${error.message}`);
  }
  await env.DB.prepare(`INSERT OR IGNORE INTO bot_follows (handle, user_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(user.username.toLowerCase(), user.id, reason, status, now())
    .run();
  return { status, handle: user.username };
}

/** Dismisses the bot's held replies nobody sent within REPLY_HOURS, and its held sightings after SIGHTING_HOURS. Run by the cron. */
export async function expireReplies(env) {
  const before = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const replies = await env.DB.prepare(
    `UPDATE x_posts SET status = 'dismissed', error = ?, updated_at = ?
     WHERE author = 'grok' AND reply_to IS NOT NULL AND status = 'draft' AND created_at < ?`,
  )
    .bind(`Expired: not sent within ${REPLY_HOURS} hours.`, now(), before(REPLY_HOURS))
    .run();
  const sightings = await env.DB.prepare(
    `UPDATE x_posts SET status = 'dismissed', error = ?, updated_at = ?
     WHERE author = 'grok' AND status = 'draft' AND source_text LIKE ? AND created_at < ?`,
  )
    .bind(`Expired: not sent within ${SIGHTING_HOURS} hours.`, now(), `Grok Bot held this for you: ${SIGHTING}%`, before(SIGHTING_HOURS))
    .run();
  return replies.meta.changes + sightings.meta.changes;
}

async function callTool(env, h, name, args = {}) {
  if (name === 'standings') return standings(env, h, args);
  if (name === 'events') return events(env, args);
  if (name === 'signals') return listSignals(env, args);
  if (name === 'drawings') return drawings(env, h, args);
  if (name === 'recent_posts') return recentPosts(env, args);
  if (name === 'post') return post(env, h, args);
  if (name === 'repost') return repost(env, h, args);
  if (name === 'follow') return follow(env, h, args);
  throw new ToolError(`No tool "${name}".`);
}

/* Transport ---------------------------------------------------------------- */

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function answer(env, h, message) {
  const { id, method, params = {} } = message ?? {};
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string') return failure(id, -32600, 'Invalid request');
  if (id === undefined) return null; // a notification
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'vectorbench', version: '1.0.0' },
      instructions: 'VectorBench, the blind arena for AI-generated SVG (vectorbench.ai). Take numbers only from standings. Posts go out as @VectorBench; replies wait for the owner.',
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    try {
      const result = await callTool(env, h, params.name, params.arguments ?? {});
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
    } catch (error) {
      if (!(error instanceof ToolError)) {
        console.error('bot tool failed:', error);
        return reply(id, { content: [{ type: 'text', text: 'Something broke on the site’s side. Nothing was posted.' }], isError: true });
      }
      return reply(id, { content: [{ type: 'text', text: error.message }], isError: true });
    }
  }
  return failure(id, -32601, `Method not found: ${method}`);
}

/** /mcp: the answer for the bot, or null (the site's 404) for anyone without its key. */
export async function botMcp(request, env, h) {
  const bearer = (request.headers.get('Authorization') ?? '').match(/^Bearer ([A-Za-z0-9_-]{32,200})$/)?.[1];
  if (!bearer || !env.BOT_TOKEN || !(await sameText(bearer, env.BOT_TOKEN))) return null;
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (request.method === 'GET') return new Response(null, { status: 405, headers: { Allow: 'POST' } }); // no server-sent stream
  if (request.method === 'DELETE') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify(failure(null, -32700, 'Parse error')), { status: 400, headers });
  }
  const batch = Array.isArray(body);
  // One at a time, in order: a batch must not get past the daily caps all at once.
  const answers = [];
  for (const message of batch ? body.slice(0, 20) : [body]) {
    const one = await answer(env, h, message);
    if (one) answers.push(one);
  }
  if (!answers.length) return new Response(null, { status: 202 });
  return new Response(JSON.stringify(batch ? answers : answers[0]), { headers });
}

/* Events ------------------------------------------------------------------- */

/**
 * Compares the standings with the last look (meta 'bot_snapshot'), writes
 * what changed to bot_events and sends it to the bot's routine webhook
 * (GROK_WEBHOOK_URL, with GROK_WEBHOOK_KEY as the Bearer token). The first
 * look only records. Also keeps the day's first look as meta 'board:<day>'
 * (BOARD_DAYS of them) for `standings` compare_days. Run by the cron after
 * the ratings are refitted.
 */
export async function noteEvents(env, h) {
  const board = await h.leaderboard(env);
  if (board.locked) return [];
  const { results: active } = await env.DB.prepare(`SELECT id, name, provider FROM models WHERE active = 1`).all();
  const ranked = board.models.filter((m) => !m.provisional);
  const snapshot = {
    active: active.map((m) => m.id).sort(),
    ranked: ranked.map((m) => m.id).sort(),
    leaders: ranked.filter((m) => m.rank === 1).map((m) => m.id).sort(),
  };
  const row = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'bot_snapshot'`).first();
  const before = row ? JSON.parse(row.value) : null;
  const found = [];
  if (before) {
    const name = (id) => board.models.find((m) => m.id === id)?.name ?? active.find((m) => m.id === id)?.name ?? id;
    for (const m of active) if (!before.active.includes(m.id)) found.push({ kind: 'joined', model: m.id, name: m.name, provider: m.provider });
    for (const m of ranked) {
      if (!before.ranked.includes(m.id)) found.push({ kind: 'ranked', model: m.id, name: m.name, provider: m.provider, rank: m.rank, rating: m.rating, low: m.low, high: m.high, votes: m.votes });
    }
    if (snapshot.leaders.length && snapshot.leaders.join() !== before.leaders.join()) {
      found.push({ kind: 'leader', leaders: snapshot.leaders.map(name), before: before.leaders.map(name), votes: board.votes });
    }
  }
  const at = now();
  const day = {
    votes: board.votes,
    round: await roundFrom(env),
    models: board.models.map(({ id, rating, low, high, rank, votes, provisional }) => ({ id, rating, low, high, rank, votes, provisional: Boolean(provisional) })),
  };
  const write = env.DB.prepare(`INSERT INTO bot_events (id, kind, data, created_at) VALUES (?, ?, ?, ?)`);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('bot_snapshot', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(snapshot)),
    env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)`).bind(`board:${at.slice(0, 10)}`, JSON.stringify(day)),
    env.DB.prepare(`DELETE FROM meta WHERE key LIKE 'board:%' AND key < ?`).bind(`board:${dayBefore(BOARD_DAYS)}`),
    ...found.map(({ kind, ...data }) => write.bind(h.newId(), kind, JSON.stringify(data), at)),
  ]);
  if (found.length) await wakeBot(env, h, { at, events: found });
  return found;
}
