// The owner's dashboard: /dash and everything under /api/dash/.
//
// Only the owner gets in. Everyone else, signed in or not, gets the same 404
// as any address that doesn't exist. The owner is whoever signs in with
// Google under the verified address in the OWNER_EMAIL secret: that sign-in
// also sets the vb_owner cookie (30 days), which is all /dash looks at. To
// get in on a new browser, open /api/auth/google/start?return=/dash.
//
// Posts for X are Grok Bot's (worker/bot.js): what it posted and reposted, and
// the drafts it held for the owner (replies and quotes of other people's
// posts, and posts naming accounts outside the labs). The owner edits a held
// draft's words, takes a picture off, posts it or dismisses it. X's API on our
// pay-per-use plan refuses replies to posts that don't mention us, and all
// quotes, so those are posted by hand in X's own composer (intentUrl).
//
//   GET    /dash                           the page (worker/dash-page.js)
//   GET    /api/dash/overview              the site's numbers, and the posts
//   POST   /api/dash/posts/<id>            a held draft: text, status (draft | dismissed)
//   GET    /api/dash/media/<id>            a post's picture
//   POST   /api/dash/media/<id>/delete     take it off a held draft
//   POST   /api/dash/posts/<id>/send       post it on X through the API; { by_hand: true } to record it posted by
//                                          hand in X's composer (the card's Sent); or { x_url } for one that went out unrecorded
//   POST   /api/dash/posts/<id>/opened     the card's Open on X was pressed (opened_at; it stays a draft until Sent)
//   GET    /x/post/<sealed id>             the phone notification's one-tap link: opens X's composer with the held
//                                          draft filled in and records it opened (no sign-in: the link is the key)
//   GET    /api/dash/drawings/<id>         a drawing's SVG, whatever its status (previews of what's waiting)
//   POST   /api/dash/outreach/<id>         { status, note, due }: where a to-do row stands (sent or replied adds a touch)
//   GET    /api/dash/push/key              notifications on the owner's devices (worker/push.js)
//   POST   /api/dash/push/subscribe | unsubscribe | test

import { seal, unseal } from './apply.js';
import { DASH_PAGE } from './dash-page.js';
import { POST_LIMIT, XError, createPost, intentUrl, uploadImage, uploadVideo, weightedLength, xKeys } from './xsend.js';
import { parsePostUrl } from './xpost.js';
import { deviceCount, notifyOwner, publicKey, subscribe, unsubscribe } from './push.js';

export const OWNER_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 4000; // room for a long post on a Premium account; the page shows the count
const HANDLE = 'VectorBench';

const now = () => new Date().toISOString();

/** Whether a finished sign-in is the owner's. */
export function isOwner(who, env) {
  const owner = String(env.OWNER_EMAIL ?? '').trim().toLowerCase();
  return Boolean(owner) && who?.provider === 'google' && Boolean(who.emailVerified) && String(who.email ?? '').toLowerCase() === owner;
}

/** The cookie that lets the owner's browser into /dash. */
export async function ownerCookie(secret, who, url) {
  // Sealed with the address too, so a change of OWNER_EMAIL shuts out the old owner's browsers.
  const value = await seal(secret, 'owner', { s: who.subject, e: String(who.email ?? '').toLowerCase() }, OWNER_MS);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `vb_owner=${value}; Path=/; Max-Age=${OWNER_MS / 1000}; HttpOnly; SameSite=Lax${secure}`;
}

/** Whether the request comes from the owner's browser. */
async function isOwnerRequest(request, env, h) {
  const value = h.readCookie(request, 'vb_owner', '[A-Za-z0-9_.-]{1,3200}');
  const owner = String(env.OWNER_EMAIL ?? '').trim().toLowerCase();
  return Boolean(value && owner && (await unseal(await h.signingSecret(env), 'owner', value))?.e === owner);
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** /dash for the owner; null for anyone else, who then gets the site's 404. */
export async function dashPage(request, env, h) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (!(await isOwnerRequest(request, env, h))) return null;
  return new Response(DASH_PAGE, { headers: PAGE_HEADERS });
}

/** Everything under /api/dash/. Throws the same 404 as an unknown endpoint unless the caller may be here. */
export async function dashApi(request, url, env, ctx, h) {
  const missing = () => new h.HttpError(404, 'No such endpoint.');
  if (!(await isOwnerRequest(request, env, h))) throw missing();
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const path = url.pathname.slice('/api/dash'.length);
  let match;

  // Beyond here a browser is acting for the owner, so it has to be our own page asking.
  if (method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new h.HttpError(403, 'Requests have to come from vectorbench.ai.');
  }

  if (method === 'GET' && path === '/overview') return h.json(await overview(env));
  if (method === 'POST' && (match = path.match(/^\/posts\/([0-9a-z-]{6,40})$/))) return editPost(request, env, h, match[1]);
  if (method === 'POST' && (match = path.match(/^\/posts\/([0-9a-z-]{6,40})\/send$/))) return send(request, env, h, match[1]);
  if (method === 'POST' && (match = path.match(/^\/posts\/([0-9a-z-]{6,40})\/opened$/))) return opened(env, h, match[1]);
  if (method === 'GET' && (match = path.match(/^\/media\/([0-9a-z-]{6,40})$/))) return picture(env, h, match[1]);
  if (method === 'POST' && (match = path.match(/^\/media\/([0-9a-z-]{6,40})\/delete$/))) return detach(env, h, match[1]);
  if (method === 'GET' && (match = path.match(/^\/drawings\/([0-9A-Za-z_-]{4,60})$/))) return drawing(env, h, match[1]);
  if (method === 'POST' && (match = path.match(/^\/outreach\/([0-9a-z-]{2,60})$/))) return editOutreach(request, env, h, match[1]);
  if (path.startsWith('/push/')) return push(request, env, h, method, path.slice('/push/'.length));
  throw missing();
}

/* Notifications --------------------------------------------------------------- */

async function push(request, env, h, method, what) {
  if (method === 'GET' && what === 'key') return h.json({ key: await publicKey(env), devices: await deviceCount(env) });
  if (method !== 'POST' || !['subscribe', 'unsubscribe', 'test'].includes(what)) throw new h.HttpError(404, 'No such endpoint.');
  if (what === 'test') {
    const took = await notifyOwner(env, h.fetcher, { title: 'VectorBench desk', body: 'Notifications work. A reply draft from Grok Bot will look like this: tap it to post.', url: '/dash', tag: 'test' }, 1);
    return h.json({ took, devices: await deviceCount(env) });
  }
  const data = await h.body(request);
  if (what === 'unsubscribe') await unsubscribe(env, data);
  else {
    try {
      await subscribe(env, data, request.headers.get('User-Agent'));
    } catch (error) {
      throw new h.HttpError(400, error.message);
    }
  }
  return h.json({ devices: await deviceCount(env) });
}

/* Posts -------------------------------------------------------------------- */

const POST_COLUMNS = `id, status, text, quote, source, source_url, source_text, under_text, author, reply_to, x_id, x_url, error, created_at, updated_at, sent_at, opened_at`;

// D1 runs a query with at most 100 bound parameters: past that it fails, and /dash showed no posts at all
// from 12 Dec 2026, when two weeks of sent posts passed 100.
const MAX_PARAMS = 100;

async function withMedia(env, rows) {
  if (!rows.length) return [];
  const results = [];
  // A post's pictures all come back in its own chunk, in order.
  for (let at = 0; at < rows.length; at += MAX_PARAMS) {
    const ids = rows.slice(at, at + MAX_PARAMS).map((r) => r.id);
    const found = await env.DB.prepare(
      `SELECT id, post_id, type, name, bytes FROM x_media WHERE post_id IN (${ids.map(() => '?').join(', ')}) AND attached = 1 ORDER BY created_at, id`,
    )
      .bind(...ids)
      .all();
    results.push(...found.results);
  }
  return rows.map((row) => ({ ...row, quote: Boolean(row.quote), media: results.filter((m) => m.post_id === row.id).map(({ post_id, ...m }) => m) }));
}

export async function onePost(env, h, id) {
  const row = await env.DB.prepare(`SELECT ${POST_COLUMNS} FROM x_posts WHERE id = ?`).bind(id).first();
  if (!row) throw new h.HttpError(404, 'No such post.');
  return (await withMedia(env, [row]))[0];
}

export function readText(h, value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new h.HttpError(400, 'A post needs some words.', 'empty');
  if (text.length > MAX_TEXT) throw new h.HttpError(400, 'That’s too long for a post.', 'too_long');
  return text;
}

const short = (value, max) => (value == null || value === '' ? null : String(value).slice(0, max));

async function editPost(request, env, h, id) {
  const data = await h.body(request);
  const post = await onePost(env, h, id);
  // One recorded as posted by hand (no post id) can come back, in case it never went out.
  const byHand = post.status === 'sent' && !post.x_id && post.source !== 'repost';
  if (post.status === 'sending' || (post.status === 'sent' && !(byHand && data.status === 'draft'))) {
    throw new h.HttpError(409, 'That post has gone out; it can’t be changed here.', 'sent');
  }
  const sets = [];
  const values = [];
  if ('text' in data) (sets.push('text = ?'), values.push(readText(h, data.text)));
  if ('status' in data) {
    if (data.status !== 'draft' && data.status !== 'dismissed') throw new h.HttpError(400, 'A draft can be kept or dismissed.');
    sets.push('status = ?', 'error = NULL', 'sent_at = NULL');
    values.push(data.status);
  }
  if (sets.length) {
    await env.DB.prepare(`UPDATE x_posts SET ${sets.join(', ')}, updated_at = ? WHERE id = ? AND status <> 'sending' AND (status <> 'sent' OR x_id IS NULL)`)
      .bind(...values, now(), id)
      .run();
  }
  return h.json({ post: await onePost(env, h, id) });
}

/* Pictures ----------------------------------------------------------------- */

async function picture(env, h, mediaId) {
  const row = await env.DB.prepare(`SELECT type FROM x_media WHERE id = ?`).bind(mediaId).first();
  const object = row && env.MEDIA ? await env.MEDIA.get(`x/${mediaId}`) : null;
  if (!object) throw new h.HttpError(404, 'No such picture.');
  return new Response(object.body, {
    headers: { 'Content-Type': row.type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" },
  });
}

async function detach(env, h, mediaId) {
  const row = await env.DB.prepare(
    `SELECT m.post_id, p.status FROM x_media m JOIN x_posts p ON p.id = m.post_id WHERE m.id = ?`,
  )
    .bind(mediaId)
    .first();
  if (!row) throw new h.HttpError(404, 'No such picture.');
  if (row.status === 'sent' || row.status === 'sending') throw new h.HttpError(409, 'That post has gone out.', 'sent');
  await env.DB.prepare(`DELETE FROM x_media WHERE id = ?`).bind(mediaId).run();
  await env.MEDIA?.delete(`x/${mediaId}`);
  return h.json({ post: await onePost(env, h, row.post_id) });
}

/* Sending ------------------------------------------------------------------ */

async function send(request, env, h, id) {
  const data = await h.body(request);
  const post = await onePost(env, h, id);
  if (post.status === 'sent') throw new h.HttpError(409, 'That post has already gone out.', 'sent');

  // Posted by hand in X's own composer (the page opened it with the words filled in).
  if (data.by_hand === true) {
    await markByHand(env, id);
    return h.json({ post: await onePost(env, h, id) });
  }

  // A send whose answer never came back: the owner found it on X and pastes the link.
  if ('x_url' in data) {
    const posted = parsePostUrl(data.x_url);
    if (!posted) throw new h.HttpError(400, 'Paste the link to the post, like https://x.com/VectorBench/status/123.', 'link');
    await env.DB.prepare(`UPDATE x_posts SET status = 'sent', x_id = ?, x_url = ?, error = NULL, sent_at = ?, updated_at = ? WHERE id = ?`)
      .bind(posted.id, posted.url, now(), now(), id)
      .run();
    return h.json({ post: await onePost(env, h, id) });
  }

  const result = await deliver(env, h, post);
  if (result.error) return h.json({ error: result.error, code: 'x_failed', post: result.post }, 502);
  return h.json({ post: result.post });
}

/** Records that a held draft was opened in X's composer (the first time). It stays a draft: Sent says it went out. */
async function markOpened(env, id) {
  await env.DB.prepare(`UPDATE x_posts SET opened_at = ? WHERE id = ? AND opened_at IS NULL`).bind(now(), id).run();
}

async function opened(env, h, id) {
  await onePost(env, h, id);
  await markOpened(env, id);
  return h.json({ post: await onePost(env, h, id) });
}

/** Records a held draft as posted by hand on X. No post id: X's composer doesn't hand it back. */
async function markByHand(env, id) {
  await env.DB.prepare(`UPDATE x_posts SET status = 'sent', x_id = NULL, x_url = NULL, error = NULL, sent_at = ?, updated_at = ? WHERE id = ? AND status IN ('draft', 'failed')`)
    .bind(now(), now(), id)
    .run();
}

const HAND_MS = 24 * 60 * 60 * 1000;

/** A one-tap link for a held draft, sent to the owner's phone (worker/push.js) (GET /x/post/<sealed id>). */
export async function handLink(env, h, id) {
  return `https://vectorbench.ai/x/post/${await seal(await h.signingSecret(env), 'xpost', { id }, HAND_MS)}`;
}

/**
 * GET /x/post/<sealed id>: the notification's link. Sends the owner on to X's
 * composer with the draft filled in, and records it opened. It stays on /dash
 * until he marks it Sent there (or it expires). A link that isn't ours, or has
 * run out, is the 404 page (null).
 */
export async function postByHand(request, url, env, h) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const sealed = url.pathname.slice('/x/post/'.length);
  const data = await unseal(await h.signingSecret(env), 'xpost', sealed);
  if (!data?.id) return null;
  const post = await env.DB.prepare(`SELECT ${POST_COLUMNS} FROM x_posts WHERE id = ?`).bind(String(data.id)).first();
  if (!post) return null;
  await markOpened(env, post.id);
  return new Response(null, { status: 302, headers: { Location: intentUrl(post), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

/**
 * Posts a draft on X: { post } once it has gone out, or { error, post } with
 * it marked failed. Throws an HttpError when it can't be tried at all (no
 * keys, too long, already on its way). Grok Bot's own posts go out through
 * here as well (worker/bot.js).
 */
export async function deliver(env, h, post) {
  const id = post.id;
  const keys = xKeys(env);
  if (!keys) throw new h.HttpError(503, 'The X API keys aren’t set on the Worker, so nothing can be posted.', 'no_keys');
  const text = readText(h, post.text);
  const limit = Number(env.X_POST_LIMIT) || POST_LIMIT;
  const length = weightedLength(text);
  if (length > limit) throw new h.HttpError(400, `That’s ${length} characters as X counts them; the limit is ${limit}.`, 'too_long');
  const quoted = post.quote ? parsePostUrl(post.source_url) : null;

  // Taken before anything is sent, so two clicks (or two tabs) can't post it twice.
  const taken = await env.DB.prepare(`UPDATE x_posts SET status = 'sending', error = NULL, updated_at = ? WHERE id = ? AND status IN ('draft', 'failed')`)
    .bind(now(), id)
    .run();
  if (!taken.meta.changes) throw new h.HttpError(409, 'That post is already being sent.', 'sending');

  try {
    const mediaIds = [];
    for (const item of post.media) {
      const object = await env.MEDIA?.get(`x/${item.id}`);
      if (!object) throw new XError(`The picture “${item.name}” is missing. Take it off and send again.`);
      const upload = String(item.type).startsWith('video/') ? uploadVideo : uploadImage;
      mediaIds.push(await upload(keys, { bytes: await object.arrayBuffer(), type: item.type, name: item.name }, h.fetcher));
    }
    const sent = await createPost(keys, { text, mediaIds, quoteId: quoted?.id ?? null, replyTo: post.reply_to ?? null, handle: HANDLE }, h.fetcher);
    await env.DB.prepare(`UPDATE x_posts SET status = 'sent', x_id = ?, x_url = ?, sent_at = ?, updated_at = ? WHERE id = ?`)
      .bind(sent.id, sent.url, now(), now(), id)
      .run();
  } catch (error) {
    const said = error instanceof XError ? error.message : 'Something broke on our side before X answered. Check the account before sending again.';
    if (!(error instanceof XError)) console.error('x send failed:', error);
    await env.DB.prepare(`UPDATE x_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`).bind(said, now(), id).run();
    return { error: said, post: await onePost(env, h, id) };
  }
  return { post: await onePost(env, h, id) };
}

/* Drawings and outreach ---------------------------------------------------- */

/** A drawing's SVG for the page's previews. Shown only in <img>, where its scripts can't run; sandboxed besides. */
async function drawing(env, h, id) {
  const row = await env.DB.prepare(`SELECT svg FROM entries WHERE id = ?`).bind(id).first();
  if (!row) throw new h.HttpError(404, 'No such drawing.');
  return new Response(row.svg, {
    headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" },
  });
}

const OUTREACH_STATUS = new Set(['todo', 'sent', 'replied', 'talking', 'granted', 'declined', 'parked']);
const FOLLOW_UP_DAYS = 7;
// Each row with its latest touch (scripts/todo.mjs records them) and how many there are.
const OUTREACH_ROWS = `SELECT o.*, t.at AS touch_at, t.direction AS touch_direction, t.channel AS touch_channel, t.summary AS touch_summary,
    (SELECT COUNT(*) FROM outreach_touches c WHERE c.row_id = o.id) AS touches
  FROM outreach o LEFT JOIN outreach_touches t ON t.id = (SELECT u.id FROM outreach_touches u WHERE u.row_id = o.id ORDER BY u.at DESC, u.id DESC LIMIT 1)`;

async function editOutreach(request, env, h, id) {
  const data = await h.body(request);
  const row = await env.DB.prepare(`SELECT status, channel FROM outreach WHERE id = ?`).bind(id).first();
  if (!row) throw new h.HttpError(404, 'No such ask.');
  const sets = [];
  const values = [];
  if ('status' in data) {
    if (!OUTREACH_STATUS.has(data.status)) throw new h.HttpError(400, 'Not a status an ask can have.');
    sets.push('status = ?');
    values.push(data.status);
    // Sent: a follow-up comes due in a week, unless a date comes with it.
    if (data.status === 'sent' && row.status !== 'sent') {
      sets.push('sent_at = ?');
      values.push(now());
      if (!('due' in data)) (sets.push('due = ?'), values.push(new Date(Date.now() + FOLLOW_UP_DAYS * 86400000).toISOString().slice(0, 10)));
    }
    if (data.status === 'granted' || data.status === 'declined') if (!('due' in data)) sets.push('due = NULL');
  }
  if ('note' in data) (sets.push('note = ?'), values.push(short(String(data.note ?? '').trim(), 1000)));
  if ('due' in data) {
    const due = data.due == null || data.due === '' ? null : String(data.due);
    if (due !== null && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new h.HttpError(400, 'A date is YYYY-MM-DD.');
    sets.push('due = ?');
    values.push(due);
  }
  if (sets.length) await env.DB.prepare(`UPDATE outreach SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...values, now(), id).run();
  // Marked sent (from to do) or replied here: kept as a touch, as `npm run todo -- touch` would.
  const touched = data.status === 'sent' && row.status === 'todo' ? ['out', 'Marked sent on /dash'] : data.status === 'replied' && (row.status === 'todo' || row.status === 'sent') ? ['in', 'Marked replied on /dash'] : null;
  if (touched) {
    await env.DB.prepare(`INSERT INTO outreach_touches (row_id, at, direction, channel, summary) VALUES (?, ?, ?, ?, ?)`).bind(id, now(), touched[0], row.channel ?? null, touched[1]).run();
  }
  return h.json({ outreach: await env.DB.prepare(`${OUTREACH_ROWS} WHERE o.id = ?`).bind(id).first() });
}

/* The site's numbers ------------------------------------------------------- */

async function overview(env) {
  const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const since = (hours) => new Date(Date.now() - hours * 3600000).toISOString();
  // Each card stands alone: one failed query leaves a gap, not an empty page.
  const safe = (work) => work().catch((error) => (console.error('dash overview:', error), null));
  const rows = (sql, ...binds) => env.DB.prepare(sql).bind(...binds).all().then((r) => r.results);

  const [counts, daily, views, referrers, board, posts, sentCount, pages, landings, pending, applications, models, prompts, partners, outreach, lastVote] = await Promise.all([
    safe(() =>
      env.DB.prepare(
        `SELECT
          (SELECT COUNT(*) FROM votes WHERE counted = 1) AS votes,
          (SELECT COUNT(*) FROM votes) AS votes_all,
          (SELECT COUNT(*) FROM votes WHERE created_at >= ?1) AS votes_day,
          (SELECT COUNT(DISTINCT voter_id) FROM votes WHERE created_at >= ?1) AS voters_day,
          (SELECT COUNT(DISTINCT voter_id) FROM votes) AS voters,
          (SELECT COUNT(*) FROM models WHERE active = 1) AS models,
          (SELECT COUNT(*) FROM prompts WHERE active = 1) AS prompts,
          (SELECT COUNT(*) FROM entries WHERE status = 'live') AS live,
          (SELECT COUNT(*) FROM entries WHERE status = 'pending' AND partner_id IS NULL) AS pending_submissions,
          (SELECT COUNT(*) FROM entries WHERE status = 'pending' AND partner_id IS NOT NULL) AS pending_partner_drawings,
          (SELECT COUNT(*) FROM partners WHERE status = 'pending') AS pending_partners,
          (SELECT COUNT(*) FROM partners WHERE status = 'approved') AS partners,
          (SELECT value FROM meta WHERE key = 'ratings_at') AS fitted`,
      )
        .bind(since(24))
        .first(),
    ),
    safe(() => rows(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS votes, COUNT(DISTINCT voter_id) AS voters FROM votes WHERE created_at >= ? GROUP BY day ORDER BY day`, `${day(13)}T00:00:00.000Z`)),
    safe(() => rows(`SELECT day, SUM(views) AS views FROM page_views WHERE day >= ? GROUP BY day ORDER BY day`, day(13))),
    safe(() => rows(`SELECT referrer, SUM(views) AS views FROM page_views WHERE day >= ? AND referrer != '' GROUP BY referrer ORDER BY views DESC LIMIT 8`, day(6))),
    safe(() =>
      rows(
        `SELECT r.rank, m.name, m.provider, r.rating, r.low, r.high, r.votes, r.wins, r.losses, r.ties,
           (SELECT COUNT(*) FROM entries e WHERE e.model_id = r.model_id AND e.status = 'live') AS live
         FROM ratings r JOIN models m ON m.id = r.model_id ORDER BY r.rating DESC LIMIT 6`,
      ),
    ),
    safe(async () =>
      withMedia(
        env,
        await rows(
          `SELECT ${POST_COLUMNS} FROM x_posts
           WHERE (author = 'grok' AND (status IN ('draft', 'sending') OR (status IN ('failed', 'dismissed') AND updated_at >= ?2)))
             OR (status = 'sent' AND sent_at >= ?1)
           ORDER BY CASE status WHEN 'sent' THEN 1 WHEN 'dismissed' THEN 2 ELSE 0 END, COALESCE(sent_at, created_at) DESC LIMIT 200`,
          since(24 * 14),
          since(24 * 2),
        ),
      ),
    ),
    safe(() =>
      env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM x_posts WHERE status = 'sent' AND sent_at >= ?1 AND COALESCE(source, '') <> 'repost') AS week,
           (SELECT COUNT(*) FROM x_posts WHERE author = 'grok' AND status = 'sent' AND sent_at >= ?2 AND COALESCE(source, '') <> 'repost') AS today,
           (SELECT COUNT(*) FROM x_posts WHERE author = 'grok' AND status = 'sent' AND sent_at >= ?2 AND source = 'repost') AS reposts`,
      )
        .bind(since(24 * 7), `${day(0)}T00:00:00.000Z`)
        .first(),
    ),
    safe(() => rows(`SELECT path, SUM(views) AS views FROM page_views WHERE day >= ? GROUP BY path ORDER BY views DESC LIMIT 8`, day(6))),
    safe(() => rows(`SELECT referrer, path, SUM(views) AS views, MIN(day) AS first, MAX(day) AS last FROM page_views WHERE day >= ? AND referrer != '' GROUP BY referrer, path ORDER BY views DESC LIMIT 200`, day(6))),
    safe(() =>
      rows(
        `SELECT e.id, e.prompt_id, p.text AS prompt, COALESCE(m.name, e.model_claim) AS model, e.effort, e.credit_platform, e.credit_handle,
           e.partner_id, pa.name AS partner, pa.credit_handle AS partner_handle, e.post_url, e.created_at
         FROM entries e JOIN prompts p ON p.id = e.prompt_id LEFT JOIN models m ON m.id = e.model_id LEFT JOIN partners pa ON pa.id = e.partner_id
         WHERE e.status = 'pending' ORDER BY e.created_at LIMIT 40`,
      ),
    ),
    safe(() => rows(`SELECT id, name, provider, credit_platform, credit_handle, setup, links, created_at FROM partners WHERE status = 'pending' ORDER BY created_at LIMIT 20`)),
    safe(() =>
      rows(
        `SELECT m.name, m.provider, (SELECT COUNT(*) FROM entries e WHERE e.model_id = m.id AND e.status = 'live') AS live,
           (SELECT MAX(created_at) FROM entries e WHERE e.model_id = m.id) AS newest
         FROM models m WHERE m.active = 1 ORDER BY live DESC, m.name`,
      ),
    ),
    safe(() => rows(`SELECT id, text FROM prompts WHERE active = 1 ORDER BY created_at DESC`)),
    safe(() => rows(`SELECT COALESCE(name, credit_handle) AS name, credit_platform, credit_handle, last_used_at FROM partners WHERE status = 'approved' ORDER BY decided_at`)),
    safe(() => rows(`${OUTREACH_ROWS} ORDER BY o.sort, o.id`)),
    safe(() => env.DB.prepare(`SELECT MAX(created_at) AS at FROM votes`).first()),
  ]);

  const days = Array.from({ length: 14 }, (_, i) => day(13 - i));
  const series = (list, field) => (list ? days.map((d) => ({ day: d, n: list.find((r) => r.day === d)?.[field] ?? 0 })) : null);
  return {
    at: now(),
    site: {
      counts,
      votes: series(daily, 'votes'),
      voters: series(daily, 'voters'),
      lastVote: lastVote?.at ?? null,
      pages,
      landings,
      pending,
      applications,
      models,
      prompts: prompts?.map((p) => ({ id: p.id, text: p.text.slice(0, 140) })) ?? null,
      partners,
      views: series(views, 'views'),
      referrers,
      board,
      votingPaused: env.VOTING_PAUSED === '1',
    },
    x: { handle: HANDLE, api: Boolean(xKeys(env)), bot: Boolean(env.BOT_TOKEN), limit: Number(env.X_POST_LIMIT) || POST_LIMIT, sentThisWeek: sentCount?.week ?? null, grokToday: sentCount?.today ?? null, repostsToday: sentCount?.reposts ?? null },
    posts: posts ?? [],
    // So the page says the posts didn't load, rather than that nothing waits.
    postsFailed: posts === null,
    outreach,
  };
}
