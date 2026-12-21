// vectorbench.ai: static pages from dist/ plus the arena API under /api/.
//
//   GET  /api/matchup            two drawings of one prompt, models hidden
//   POST /api/votes              records a vote (and any judgments by criterion made with it), answers with who drew what
//   POST /api/criteria           after a vote: which SVG was better on each criterion (optional)
//   GET  /api/criteria           each model's win rate on each criterion
//   POST /api/pass               trades a passed bot check for a day's voter pass
//   GET  /api/leaderboard        the current ratings
//   GET  /api/entries/<id>.svg   one drawing, served as an inert image
//   GET  /api/auth/<provider>/start     begins a Google or Discord sign-in
//   GET  /api/auth/<provider>/callback  where the provider sends the browser back
//   POST /api/auth/signout       forgets the sign-in
//   GET  /api/partners/apply     who is signed in, which ways of signing in are switched on,
//                                and their partner application
//   POST /api/partners/apply     sends or edits that application, while it's undecided
//   POST /api/partners/key       once approved: issues their partner key, shown once
//   GET  /api/partners/me        (signed in, or partner key) the models and prompts, and what they've sent
//   POST /api/partners/drawings  (signed in, or partner key) one drawing of a prompt by a model, held for review
//   GET  /api/sources            where the live drawings came from, and who sent them
//   POST /api/hit                counts one page view (no visitor id)
//   GET  /api/post?url=          one X post's author and words, for the preview page
//   /dash and /api/dash/*        the owner's dashboard; a 404 for everyone else (worker/dash.js)
//
// Outside /api/, worker/seo.js writes the live standings into /, /leaderboard,
// /models/<id>, /sitemap.xml and /llms.txt for readers that run no scripts.
//
// VOTING_PAUSED = "1" (a secret, so it takes effect without a deploy) stops
// pairs being dealt and votes being taken; everything else stays up. See
// RUNBOOK.md.
//
// Ratings are refitted when the leaderboard is read after new votes, and by
// the cron trigger as a backstop.

import { advanceRound } from './round.js';
import { CRITERIA_COUNTS, CRITERIA_MIN_JUDGMENTS, CRITERIA_WINDOW_MS, CRITERION_OUTCOMES, criteriaFor, criteriaList, tally } from './criteria.js';
import { PROVIDERS, SESSION_MS, STATE_MS, authorizeUrl, available, identify, pkceChallenge, randomToken, seal, unseal } from './apply.js';
import { PASS_MS, addressKeys, passIsValid, passedTurnstile, signPass } from './guard.js';
import { BASE, BOOTSTRAP_ROUNDS, INIT_RATING, MIN_VOTES_TO_RANK as PROVISIONAL_VOTES, SCALE, rate } from './rating.js';
import { drawPair, motionLed, pairKey } from './deal.js';
import { verifyAttestation } from './attest.js';
import { SetupError, effortLabel, hashPartnerKey, newPartnerKey, partnerNotice, readPartnerKey, readRun, readSet, readSigned } from './partner.js';
import { OG_PATH, ogPicture } from './og.js';
import { seoResponse } from './seo.js';
import { MAX_SVG_BYTES, SvgError, cleanSvg } from './svg.js';
import { PostError, fetchPost } from './xpost.js';
import { dashApi, dashPage, isOwner, ownerCookie, postByHand } from './dash.js';
import { botMcp, expireReplies, noteEvents } from './bot.js';
import { TRACK_CRON, runTrackers } from './signals.js';
import { SHARE_CODE, cardLayout, newShareCode, pictureLayout, pictureSize, readShareToken, shareVideoKey, sharePage, sharePageCsp, sharePng, videoSize } from './share.js';

const MIN_THINK_MS = 1500; // nobody compares two drawings faster than this
// A pair is judged once per address in this time, whatever cookie asks. It
// is what stops someone clearing their cookies and voting on everything
// again, which a tester did on 16 November 2026: 130 pairs, twice, in a
// quarter of an hour. People who share an address (a household, an office)
// share the pairs between them for a day; that is the price, and why it is
// a day and not longer.
const ADDRESS_MEMORY_MS = 24 * 60 * 60 * 1000;
const MATCHUP_TTL_MS = 6 * 60 * 60 * 1000;
// Dealing is allowed at twice the voting pace, to leave room for skips.
const MATCHUPS_PER_MINUTE = 60;
const ADDRESS_MATCHUPS_PER_MINUTE = 240; // with the bot check on, like ADDRESS_VOTES_PER_MINUTE below
// One voter (one cookie) can cast this many. A person voting flat out
// manages about 20 a minute.
const VOTES_PER_MINUTE = 30;
const VOTER_VOTES_PER_DAY = 300;
// One address is often many people: an office, a campus, a phone network.
// Once every voter has to clear the bot check, the address is allowed more
// than a single voter; until then it is held to one voter's pace, because
// a new cookie is free.
const ADDRESS_VOTES_PER_MINUTE = 120;
const ADDRESS_VOTES_PER_DAY = 1500;
const PENDING_LIMIT = 2000;
// The sender of the emails the Worker sends (partner decisions).
const ASK_FROM = { email: 'launchpad@vectorbench.ai', name: 'VectorBench' };
// Answers go to the one address that is read (scripts/mail-setup.mjs).
const ASK_REPLY_TO = 'admin@vectorbench.ai';
// Where the link in a partner decision email leads, whichever host took the request.
const SITE = 'https://vectorbench.ai';
const POOL_TTL_MS = 30_000;
// A vote shows in the count and the standings within a few seconds of being
// cast: the ratings are refitted at most this often (a fit takes about 15 ms),
// and the leaderboard's answer is shared between readers for no longer than
// LEADERBOARD_SHARED_S. The voter's own location drops its copy at once.
const RATINGS_MIN_AGE_MS = 3_000;
const LEADERBOARD_SHARED_S = 2;
// The criteria chart moves slowly: far fewer judgments than votes.
const CRITERIA_SHARED_S = 30;
// The audience figures on /sponsors move slowly: one count serves five minutes.
const AUDIENCE_SHARED_S = 300;
const OUTCOMES = new Set(['left', 'right', 'tie', 'both_bad']);

class HttpError extends Error {
  constructor(status, message, code, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

// What every answer carries unless it sets its own. The static files get the
// full set, page CSP included, from the _headers file (scripts/build.mjs);
// these cover what the Worker writes itself: the API, redirects, share pages.
const BASELINE_HEADERS = [
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"],
];

export default {
  async fetch(request, env, ctx) {
    const response = await respond(request, env, ctx);
    const missing = BASELINE_HEADERS.filter(([name]) => !response.headers.has(name));
    if (!missing.length && env.STAGING !== '1') return response;
    const out = new Response(response.body, response);
    for (const [name, value] of missing) out.headers.set(name, value);
    // The staging copy (wrangler.jsonc) is kept out of search engines.
    if (env.STAGING === '1') out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return out;
  },

  async scheduled(event, env, ctx) {
    // The trackers have their own, faster cron (worker/signals.js): what they notice is worth most in its first minutes.
    if (event?.cron === TRACK_CRON) {
      ctx.waitUntil(runTrackers(env, botHelpers).catch((error) => console.error('cron trackers failed:', error)));
      return;
    }
    // Each job stands alone: a failed refit mustn't stop the clear-out, which
    // the privacy page's retention times depend on.
    // A new round of drawings switches the counted votes first (worker/round.js), then the ratings are refitted.
    const ratings = advanceRound(env).then((round) => {
      if (round?.switched) console.log(`round switched: votes from ${round.since} on (${round.votes} votes, fewest per model ${round.fewest})`);
      return refreshRatings(env, { force: true });
    });
    const jobs = {
      ratings,
      // What changed for Grok Bot to post about (worker/bot.js), once the ratings are fresh.
      bot: ratings.then(() => noteEvents(env, botHelpers)),
      // Held replies the owner didn't send in time are dropped (worker/bot.js).
      replies: expireReplies(env),
      prune: prune(env),
      partners: notifyPartners(env),
      pictures: drawMissingSharePictures(env, ctx),
    };
    ctx.waitUntil(
      Promise.allSettled(Object.values(jobs)).then((results) => {
        results.forEach((result, i) => {
          if (result.status === 'rejected') console.error(`cron ${Object.keys(jobs)[i]} failed:`, result.reason);
        });
      }),
    );
  },
};

async function respond(request, env, ctx) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) {
    if (env.STAGING === '1' && url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
    // The pages crawlers read without running scripts get the live standings
    // written into them (worker/seo.js). Anything else, and anything that
    // goes wrong there, is the static file.
    if (url.pathname === '/mcp') {
      // Grok Bot's MCP server (worker/bot.js). For anyone without its key, the 404 page.
      const bot = await botMcp(request, env, botHelpers).catch((error) => (console.error(error), null));
      return bot ?? env.ASSETS.fetch(request);
    }
    if (url.pathname.startsWith('/x/post/')) {
      // A held draft's one-tap link, from emails sent before they stopped (worker/dash.js). Anything else, the 404 page.
      const sent = await postByHand(request, url, env, dashHelpers).catch((error) => (console.error(error), null));
      return sent ?? env.ASSETS.fetch(request);
    }
    if (url.pathname === '/dash') {
      // The owner's dashboard. For anyone else there is no file by that name, so they get the 404 page.
      const dash = await dashPage(request, env, dashHelpers).catch((error) => (console.error(error), null));
      return dash ?? env.ASSETS.fetch(request);
    }
    // A shared drawing: the tags a link preview reads, then on to the arena.
    const shared = url.pathname.match(/^\/s\/([^/]+)\/?$/);
    if (shared) {
      // Rate-limited and cached like the API's reads: each miss is a database query.
      const page = await throttle(request, env, 'GET', '/s/')
        .then(() => cached(request, ctx, async () => (await getSharePage(url, env, ctx, shared[1])) ?? new Response(null, { status: 404 })))
        .catch((error) => (error instanceof HttpError || console.error(error), null));
      return page?.status === 200 ? page : Response.redirect(`${url.origin}/arena`, 302);
    }
    const written = await seoResponse(request, url, env, ctx, { standings: leaderboard }).catch((error) => (console.error(error), null));
    return written ?? permanent(request, url, await env.ASSETS.fetch(request));
  }
  try {
    return await route(request, url, env, ctx);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message, code: error.code, ...error.extra }, error.status);
    console.error(error);
    return json({ error: 'Something broke on our side. Try again in a moment.' }, 500);
  }
}

/**
 * The asset server sends /leaderboard/, /leaderboard.html and /index.html to
 * the page's one address with a 307, which tells search engines the move is
 * temporary. Those addresses run the Worker first (wrangler.jsonc), and the
 * move is made permanent here, in one hop, to an absolute address.
 */
function permanent(request, url, response) {
  if (![307, 308].includes(response.status) || !['GET', 'HEAD'].includes(request.method)) return response;
  const location = response.headers.get('Location');
  if (!location) return response;
  const to = new URL(location, url);
  if (to.origin !== url.origin) return response;
  const headers = new Headers(response.headers);
  headers.set('Location', to.href);
  return new Response(null, { status: 301, headers });
}

async function route(request, url, env, ctx) {
  const { pathname } = url;
  // HEAD is answered as GET; the runtime drops the body.
  const method = request.method === 'HEAD' ? 'GET' : request.method;

  if (method === 'POST') {
    // Only this site's own pages may post.
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Requests have to come from vectorbench.ai.');
    // The type itself, not a parameter that mentions it: text/plain with
    // "application/json" tucked in is a request another site can send.
    if (!/^application\/json\s*(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
      throw new HttpError(415, 'Send JSON.');
    }
  }

  await throttle(request, env, method, pathname);

  if (pathname.startsWith('/api/dash/')) return dashApi(request, url, env, ctx, dashHelpers);

  if (method === 'GET' && pathname === '/api/matchup') {
    // Dealing is only for our own pages. Another site embedding the address
    // would spend its visitors' deals (and so their address's allowance).
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') throw new HttpError(403, 'Requests have to come from vectorbench.ai.');
    return getMatchup(request, url, env);
  }
  if (method === 'POST' && pathname === '/api/votes') return postVote(request, env, ctx);
  if (method === 'POST' && pathname === '/api/pass') return postPass(request, url, env);
  if (method === 'POST' && pathname === '/api/criteria') return postCriteria(request, env);
  if (method === 'GET' && pathname === '/api/criteria') {
    return cached(request, ctx, async () => json(await criteriaBoard(env)), { shared: CRITERIA_SHARED_S });
  }
  if (method === 'GET' && pathname === '/api/leaderboard') {
    return cached(request, ctx, () => getLeaderboard(env), { shared: LEADERBOARD_SHARED_S });
  }
  if (method === 'GET' && pathname === '/api/audience') return cached(request, ctx, () => getAudience(env), { shared: AUDIENCE_SHARED_S });
  if (method === 'POST' && pathname === '/api/auth/signout') return postSignOut(url);
  if (method === 'GET' && pathname === '/api/partners/apply') return getPartnerApplication(request, env);
  if (method === 'POST' && pathname === '/api/partners/apply') return postPartnerApplication(request, env);
  if (method === 'POST' && pathname === '/api/partners/key') return postPartnerKey(request, env);
  if (method === 'GET' && pathname === '/api/partners/me') return getPartnerMe(request, env);
  if (method === 'POST' && pathname === '/api/partners/drawings') return postPartnerDrawing(request, env);
  const auth = pathname.match(/^\/api\/auth\/(google|discord)\/(start|callback)$/);
  if (method === 'GET' && auth) return auth[2] === 'start' ? startSignIn(url, env, auth[1]) : finishSignIn(request, url, env, auth[1]);
  if (method === 'GET' && pathname === '/api/sources') return cached(request, ctx, () => getSources(env));
  if (method === 'POST' && pathname === '/api/hit') return postHit(request, url, env);
  if (method === 'GET' && pathname === '/api/post') return getPost(url);
  if (method === 'POST' && pathname === '/api/warm') return postWarm(request, env, ctx);

  const drawing = pathname.match(/^\/api\/entries\/([0-9a-z-]{6,40})\.svg$/);
  if (method === 'GET' && drawing) return cached(request, ctx, () => getDrawing(env, drawing[1]));

  const picture = pathname.match(/^\/api\/share\/(card\/)?([0-9a-z-]{6,80})\.png$/);
  if (method === 'GET' && picture) return cached(request, ctx, () => getSharePicture(env, ctx, picture[2], Boolean(picture[1])));

  // The leaderboard's and a model's link-preview picture (worker/og.js): its rank and rating, drawn live.
  const preview = pathname.match(OG_PATH);
  if (method === 'GET' && preview) {
    const drawn = await ogPicture(url, env, ctx, { standings: leaderboard, id: preview[1] ?? null });
    if (!drawn) throw new HttpError(404, 'No such picture.');
    return drawn;
  }

  const video = pathname.match(/^\/api\/share\/([0-9a-z-]{6,80})\.mp4$/);
  // A byte range (Discord asks for one) is answered from the bucket, never kept in the cache.
  if (method === 'GET' && video) return request.headers.has('Range') ? getShareVideo(env, video[1], request.headers) : cached(request, ctx, () => getShareVideo(env, video[1]));

  throw new HttpError(404, 'No such endpoint.');
}

/* Helpers ---------------------------------------------------------------- */

// What worker/dash.js borrows from here. The fetch is looked up when called, so a test can stand in for X.
const dashHelpers = {
  HttpError,
  json: (...args) => json(...args),
  body: (...args) => body(...args),
  readCookie: (...args) => readCookie(...args),
  signingSecret: (...args) => signingSecret(...args),
  newId: () => newId(),
  fetcher: (...args) => fetch(...args),
};

// What worker/bot.js borrows: the dashboard's, plus the standings and share codes.
const botHelpers = {
  ...dashHelpers,
  leaderboard: (...args) => leaderboard(...args),
  shareCodes: (...args) => shareCodes(...args),
};

/**
 * How many people use the site, for /sponsors: totals only, the kind the
 * privacy page says anyone may see. Nothing here is about a voter.
 */
async function getAudience(env) {
  const week = ago(7 * 86_400_000);
  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM votes WHERE counted = 1) AS votes,
       (SELECT COUNT(*) FROM votes WHERE counted = 1 AND created_at >= ?1) AS week_votes,
       (SELECT COUNT(DISTINCT voter_id) FROM votes WHERE counted = 1 AND created_at >= ?1) AS week_voters,
       (SELECT COALESCE(SUM(views), 0) FROM page_views WHERE day >= ?2) AS week_views`,
  )
    .bind(week, week.slice(0, 10))
    .first();
  return json({ votes: row.votes, week: { votes: row.week_votes, voters: row.week_voters, views: row.week_views }, at: now() });
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

/**
 * Answers a public GET from Cloudflare's cache at this location when it can,
 * for as long as the response's own Cache-Control allows. A Worker's answer
 * isn't cached by the CDN on its own, so without this every read of the
 * leaderboard or a drawing is a database query, and a loop of them could
 * crowd out votes. Only successful answers are kept.
 *
 * `shared` is for an answer that has to be current when the page is
 * refreshed (the vote count): it is kept here for that many seconds whatever
 * its own Cache-Control says, and browsers are told not to keep it at all.
 */
async function cached(request, ctx, answer, { shared = null } = {}) {
  const cache = globalThis.caches?.default;
  if (!cache) return answer();
  const key = cacheKey(request.url);
  const hit = await cache.match(key);
  if (hit) return shared === null ? hit : withCacheControl(hit, 'no-store');
  const response = await answer();
  if (response.status === 200) {
    const kept = shared === null ? response.clone() : withCacheControl(response.clone(), `public, max-age=${shared}`);
    ctx.waitUntil(cache.put(key, kept));
  }
  return response;
}

// Keyed on the path alone: these answers are the same for everyone, and none
// of them reads a query string, so `?r=1` mustn't skip the cache.
const cacheKey = (address, path = null) => {
  const url = new URL(path ?? address, address);
  return new Request(url.origin + url.pathname, { method: 'GET' });
};

function withCacheControl(response, value) {
  const copy = new Response(response.body, response);
  copy.headers.set('Cache-Control', value);
  return copy;
}

/** Drops this location's copy of a cached answer, so the next read is made fresh. */
function forget(request, ctx, path) {
  const cache = globalThis.caches?.default;
  if (cache) ctx.waitUntil(cache.delete(cacheKey(request.url, path)).catch(() => {}));
}

// The largest request body read: room for the biggest drawing as JSON, with
// its escaping, plus a partner's run log.
const MAX_BODY_BYTES = 3 * MAX_SVG_BYTES;

const now = () => new Date().toISOString();
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (length) => hex(crypto.getRandomValues(new Uint8Array(length)));
const newId = () => `${Date.now().toString(36)}-${randomHex(4)}`;

async function sha256(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

async function body(request) {
  const tooBig = () => new HttpError(413, 'That’s more than we accept in one go.', 'too_big');
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) throw tooBig();
  // Counted as it arrives, since a body sent in chunks carries no length.
  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        reader.cancel().catch(() => {});
        throw tooBig();
      }
      chunks.push(value);
    }
  }
  try {
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new HttpError(400, 'Send a JSON object.');
}

// The edge rate limiters (wrangler.jsonc). They count in memory at the
// Cloudflare location, so a flood is turned away here before it costs a
// database query. They are approximate and per location; the exact limits
// are the database counts further down.
//   API_LIMIT    everything that writes, and dealing pairs
//   CHECK_LIMIT  the few requests that make us call another service or that
//                invite guessing: the bot check, fetching an X post, signing
//                in, applying to be a partner and getting a partner key
//   READ_LIMIT   every other read. They are mostly answered from the cache,
//                but a miss is a database query.
const CHECKED = new Set([
  'POST /api/pass', 'GET /api/post', 'POST /api/partners/apply', 'POST /api/partners/key',
  ...['google', 'discord'].flatMap((provider) => [`GET /api/auth/${provider}/start`, `GET /api/auth/${provider}/callback`]),
]);

async function throttle(request, env, method, pathname) {
  const counted = method === 'POST' || pathname === '/api/matchup';
  const checked = CHECKED.has(`${method} ${pathname}`);
  const read = !counted && !checked;
  const key = addressKeys(request.headers.get('CF-Connecting-IP')).address;
  const over = async (limiter) => limiter && !(await limiter.limit({ key })).success;
  if ((checked && (await over(env.CHECK_LIMIT))) || (counted && (await over(env.API_LIMIT))) || (read && (await over(env.READ_LIMIT)))) {
    throw new HttpError(429, 'That’s a lot of requests from your network. Wait a minute, then carry on.', 'slow_down');
  }
}

let ipSalt;

/**
 * Who is asking, as far as we keep it: salted hashes of their address and of
 * the network around it (worker/guard.js), and the number of the network
 * operator. The address itself is never stored.
 */
async function visitor(request, env) {
  // The salt is the IP_SALT secret, so the database on its own can't be
  // used to work the hashes back to addresses. Without the secret (local
  // development, tests) one is made up and kept in the database.
  if (!ipSalt) {
    if (env.IP_SALT) ipSalt = env.IP_SALT;
    else {
      await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('ip_salt', ?)`).bind(randomHex(16)).run();
      ipSalt = (await env.DB.prepare(`SELECT value FROM meta WHERE key = 'ip_salt'`).first()).value;
    }
  }
  const { address, network } = addressKeys(request.headers.get('CF-Connecting-IP'));
  const [ipHash, netHash] = await Promise.all([sha256(`${ipSalt}:${address}`), sha256(`${ipSalt}:net:${network}`)]);
  const asn = Number(request.cf?.asn);
  return { ipHash: ipHash.slice(0, 32), netHash: netHash.slice(0, 32), asn: Number.isInteger(asn) && asn > 0 ? asn : null };
}

function readCookie(request, name, pattern) {
  const match = (request.headers.get('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${name}=(${pattern})(?:;|$)`));
  return match?.[1];
}

const readVoter = (request) => readCookie(request, 'vb_voter', '[0-9a-f]{32}');

function cookie(name, value, maxAge, url) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

const voterCookie = (id, url) => cookie('vb_voter', id, 31536000, url);

/* The bot check ------------------------------------------------------------ */

// With TURNSTILE_SITE_KEY and TURNSTILE_SECRET set (`npm run turnstile:setup`),
// a browser has to clear Cloudflare Turnstile before its votes are taken:
// once, in exchange for a pass (the vb_pass cookie) that is good for a day
// and only for that browser's voter ID. Without the keys the check is off.
const checkOn = (env) => Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET);

// A pass is signed for the voter ID and the network (/24, or /48 for IPv6)
// that earned it, so one solved check can't be carried across a pool of proxies.
const passHolder = (request, voter) => voter && `${voter}@${addressKeys(request.headers.get('CF-Connecting-IP')).network}`;

const hasPass = (request, env) =>
  passIsValid(env.TURNSTILE_SECRET, passHolder(request, readVoter(request)), readCookie(request, 'vb_pass', '[0-9a-z.]{1,100}'));

/**
 * Turns away a request whose bot check didn't pass. The token must have been
 * earned on this very host and for this purpose. (Under `wrangler dev`
 * requests present as vectorbench.ai while the page is on localhost, so
 * leave the keys unset there.)
 */
async function requireTurnstile(request, env, token, action) {
  const passed = await passedTurnstile({
    secret: env.TURNSTILE_SECRET,
    token,
    ip: request.headers.get('CF-Connecting-IP'),
    action,
    hostname: new URL(request.url).hostname,
    testKeys: Boolean(env.STAGING),
  });
  if (!passed) throw new HttpError(403, 'The “not a robot” check didn’t pass. Reload the page and try again.', 'turnstile');
}

async function postPass(request, url, env) {
  if (!checkOn(env)) return new Response(null, { status: 204 });
  const voter = readVoter(request);
  if (!voter) throw new HttpError(400, 'Open the Battle Room first.', 'expired');
  const { token } = await body(request);
  await requireTurnstile(request, env, token, 'vote');
  const pass = await signPass(env.TURNSTILE_SECRET, passHolder(request, voter));
  return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie('vb_pass', pass, PASS_MS / 1000, url), 'Cache-Control': 'no-store' } });
}

function credit(row) {
  if (!row.credit_platform || !row.credit_handle) return null;
  const first = oneCredit(row.credit_platform, row.credit_handle, row.credit_user_id);
  // A second place the sender can be found (entries.credit_also), shown after the first.
  let also = null;
  try {
    const extra = row.credit_also ? JSON.parse(row.credit_also) : null;
    if (extra?.handle && ['x', 'discord'].includes(extra.platform)) also = oneCredit(extra.platform, extra.handle, extra.userId);
  } catch {
    also = null;
  }
  return also ? { ...first, also } : first;
}

function oneCredit(platform, handle, userId) {
  if (platform === 'x') return { platform: 'x', handle, url: `https://x.com/${handle}` };
  return {
    platform: 'discord',
    handle,
    // Discord only links to profiles by numeric id.
    url: userId && /^\d+$/.test(String(userId)) ? `https://discord.com/users/${userId}` : null,
  };
}

/** The X post a drawing came from, once its words have been fetched. */
function post(row) {
  if (!row.post_id || row.post_text === null) return null;
  return {
    id: row.post_id,
    url: row.post_url,
    author: row.post_author,
    handle: row.post_handle,
    text: row.post_text,
    date: row.post_date,
    // The drawing's code was rendered and matched the picture in the post.
    checked: Boolean(row.post_checked_at),
  };
}

/* Matchups --------------------------------------------------------------- */

let pool;

// Counted votes in the current round, or in the coming one while it waits
// for its votes (worker/round.js).
const DEALT_VOTES = `counted = 1 AND created_at >= COALESCE(
  (SELECT value FROM meta WHERE key = 'round_pending'), (SELECT value FROM meta WHERE key = 'round_from'), '')`;

/**
 * Every drawing that can be shown, grouped by prompt, and how the votes fall
 * so far. One pool: any two models' live drawings of a prompt can meet,
 * whoever made them.
 */
async function loadPool(env) {
  if (pool && Date.now() - pool.at < POOL_TTL_MS) return pool;
  // Deals that arrive together while the pool is stale share one load.
  return (poolLoading ??= loadPoolNow(env).finally(() => (poolLoading = null)));
}

let poolLoading;

async function loadPoolNow(env) {
  const [entries, ratings, prompts, pairVotes, promptVotes, motionVotes] = await env.DB.batch([
    // A partner's drawing is shown only while the partner is in good standing.
    env.DB.prepare(
      `SELECT e.id, e.prompt_id, e.model_id, e.animated FROM entries e
       JOIN models m ON m.id = e.model_id AND m.active = 1
       JOIN prompts p ON p.id = e.prompt_id AND p.active = 1
       WHERE e.status = 'live'
         AND (e.partner_id IS NULL OR EXISTS (SELECT 1 FROM partners pa WHERE pa.id = e.partner_id AND pa.status = 'approved'))`,
    ),
    env.DB.prepare(`SELECT model_id, rating, votes FROM ratings`),
    env.DB.prepare(`SELECT id, text FROM prompts WHERE active = 1`),
    // The votes the leaderboard is fitted from, or will be (worker/deal.js).
    env.DB.prepare(`SELECT left_model, right_model, COUNT(*) AS n FROM votes WHERE ${DEALT_VOTES} GROUP BY left_model, right_model`),
    env.DB.prepare(`SELECT prompt_id, COUNT(*) AS n FROM votes WHERE ${DEALT_VOTES} GROUP BY prompt_id`),
    // Every counted round, not just this one: decisive votes between an
    // animated drawing and a still one, by which side won (motionLed).
    env.DB.prepare(
      `SELECT v.prompt_id,
              SUM(CASE WHEN v.outcome = 'left' THEN l.animated ELSE r.animated END) AS animated_wins,
              SUM(CASE WHEN v.outcome = 'left' THEN r.animated ELSE l.animated END) AS still_wins
       FROM votes v
       JOIN entries l ON l.id = v.left_entry
       JOIN entries r ON r.id = v.right_entry
       WHERE v.counted = 1 AND v.voided_at IS NULL AND v.outcome IN ('left', 'right') AND l.animated != r.animated
       GROUP BY v.prompt_id`,
    ),
  ]);

  // prompt -> model -> entry ids. A model can have several live drawings of a prompt.
  const byPrompt = new Map();
  for (const entry of entries.results) {
    if (!byPrompt.has(entry.prompt_id)) byPrompt.set(entry.prompt_id, new Map());
    const models = byPrompt.get(entry.prompt_id);
    if (!models.has(entry.model_id)) models.set(entry.model_id, []);
    models.get(entry.model_id).push(entry.id);
  }
  for (const [promptId, models] of byPrompt) if (models.size < 2) byPrompt.delete(promptId);

  const pairs = new Map();
  const modelVotes = new Map();
  for (const row of pairVotes.results) {
    const key = pairKey(row.left_model, row.right_model);
    pairs.set(key, (pairs.get(key) ?? 0) + row.n);
    for (const model of [row.left_model, row.right_model]) modelVotes.set(model, (modelVotes.get(model) ?? 0) + row.n);
  }

  pool = {
    at: Date.now(),
    byPrompt,
    modelOf: new Map(entries.results.map((e) => [e.id, e.model_id])),
    ratings: new Map(ratings.results.map((r) => [r.model_id, r])),
    pairVotes: pairs,
    modelVotes,
    promptVotes: new Map(promptVotes.results.map((r) => [r.prompt_id, r.n])),
    prompts: new Map(prompts.results.map((p) => [p.id, p.text])),
    animated: new Set(entries.results.filter((e) => e.animated).map((e) => e.id)),
    motionMatched: new Set(
      motionVotes.results.filter((r) => motionLed(r.animated_wins, r.still_wins)).map((r) => r.prompt_id),
    ),
  };
  return pool;
}

const votingPaused = (env) => env.VOTING_PAUSED === '1';

async function getMatchup(request, url, env) {
  if (votingPaused(env)) return json({ matchup: null, reason: 'paused' });
  const { ipHash } = await visitor(request, env);
  const known = readVoter(request);
  const voter = known ?? randomHex(16);
  const headers = known ? {} : { 'Set-Cookie': voterCookie(voter, url) };

  const dealtSince = (column, value) =>
    env.DB.prepare(`SELECT COUNT(*) AS n FROM matchups WHERE ${column} = ? AND created_at > ?`).bind(value, ago(60_000));
  // The limits are checked alongside the reads, which change nothing, so a
  // deal costs one round trip to the database before its insert, not two.
  const [limits, currentPool, history, dealt] = await Promise.all([
    env.DB.batch([dealtSince('ip_hash', ipHash), dealtSince('voter_id', voter)]),
    loadPool(env),
    // What this browser has judged, ever, and what its address has judged
    // lately under any cookie (ADDRESS_MEMORY_MS).
    env.DB.prepare(
      `SELECT left_entry, right_entry FROM (
         SELECT left_entry, right_entry, created_at FROM votes WHERE voter_id = ?1
         UNION ALL
         SELECT left_entry, right_entry, created_at FROM votes WHERE ip_hash = ?2 AND voter_id != ?1 AND created_at > ?3
       ) ORDER BY created_at DESC LIMIT 4000`,
    )
      .bind(voter, ipHash, ago(ADDRESS_MEMORY_MS))
      .all(),
    // Voted or skipped: what this visitor was shown last.
    env.DB.prepare(`SELECT prompt_id, left_entry, right_entry FROM matchups WHERE voter_id = ? ORDER BY created_at DESC LIMIT 6`)
      .bind(voter)
      .all(),
  ]);
  const [addressDeals, voterDeals] = limits.map((answer) => answer.results[0].n);
  if (voterDeals >= MATCHUPS_PER_MINUTE || addressDeals >= (checkOn(env) ? ADDRESS_MATCHUPS_PER_MINUTE : MATCHUPS_PER_MINUTE)) {
    throw new HttpError(429, 'That’s a lot of skipping. Wait a minute, then carry on.', 'slow_down');
  }

  const seen = new Set(history.results.map((v) => pairKey(v.left_entry, v.right_entry)));
  const recent = dealt.results.map((m) => ({
    promptId: m.prompt_id,
    models: [currentPool.modelOf.get(m.left_entry), currentPool.modelOf.get(m.right_entry)],
  }));

  const drawn = drawPair(currentPool, { seen, recent });
  if (!drawn) {
    return json({ matchup: null, reason: currentPool.byPrompt.size === 0 ? 'empty' : 'finished' }, 200, headers);
  }

  const id = newId();
  await env.DB.prepare(
    `INSERT INTO matchups (id, prompt_id, left_entry, right_entry, voter_id, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, drawn.promptId, drawn.pair[0], drawn.pair[1], voter, ipHash, now())
    .run();

  return json(
    {
      matchup: {
        id,
        prompt: currentPool.prompts.get(drawn.promptId),
        left: `/api/entries/${drawn.pair[0]}.svg`,
        right: `/api/entries/${drawn.pair[1]}.svg`,
        // What the pair can be judged on, besides the vote (worker/criteria.js).
        criteria: criteriaFor(drawn.pair.some((entry) => currentPool.animated.has(entry))),
      },
      // The page clears the bot check while the visitor looks at the pair.
      ...(checkOn(env) && !(await hasPass(request, env)) ? { check: env.TURNSTILE_SITE_KEY } : {}),
    },
    200,
    headers,
  );
}

async function getDrawing(env, id) {
  const row = await env.DB.prepare(`SELECT svg FROM entries WHERE id = ? AND status = 'live'`).bind(id).first();
  if (!row) throw new HttpError(404, 'No such SVG.');
  return new Response(row.svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
      // Opened directly, the file still can't run or load anything.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      'X-Content-Type-Options': 'nosniff',
      // Live drawings are public, so other pages may load them into a canvas
      // (to share one as an image, say) without the canvas going blank.
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/* Sharing (worker/share.js) ----------------------------------------------- */

/** The drawing a share link is for. A retired drawing's link still works. */
async function sharedEntry(env, token, columns) {
  // The ten digits, or one of the first links: the drawing's id, signed.
  const id = SHARE_CODE.test(token)
    ? (await env.DB.prepare(`SELECT entry_id FROM shares WHERE code = ?`).bind(token).first())?.entry_id
    : await readShareToken(await legacySecret(env), token);
  if (!id) return null;
  return env.DB.prepare(
    `SELECT ${columns} FROM entries e JOIN models m ON m.id = e.model_id JOIN prompts p ON p.id = e.prompt_id
     WHERE e.id = ? AND e.status IN ('live', 'retired')`,
  )
    .bind(id)
    .first();
}

/**
 * Each drawing's share code, made the first time its model is shown:
 * drawing id → code. A drawing is left out if its code couldn't be made
 * (the digits were taken, or the write failed); the next vote tries again.
 */
async function shareCodes(env, ids, ctx = null) {
  const marks = ids.map(() => '?').join(', ');
  const read = async () =>
    new Map((await env.DB.prepare(`SELECT entry_id, code FROM shares WHERE entry_id IN (${marks})`).bind(...ids).all()).results.map((row) => [row.entry_id, row.code]));
  try {
    let codes = await read();
    const missing = ids.filter((id) => !codes.has(id));
    if (missing.length) {
      const add = env.DB.prepare(`INSERT OR IGNORE INTO shares (entry_id, code, created_at) VALUES (?, ?, ?)`);
      await env.DB.batch(missing.map((id) => add.bind(id, newShareCode(), now())));
      codes = await read();
      if (ctx && env.MEDIA) ctx.waitUntil(drawAhead(env, ctx, missing));
    }
    return codes;
  } catch (error) {
    console.error('share codes:', error);
    return new Map();
  }
}

/** Draws the share pictures of drawings just given codes, so they are ready before any link is pasted. */
async function drawAhead(env, ctx, ids) {
  try {
    const { results } = await env.DB.prepare(`SELECT svg, svg_hash FROM entries WHERE id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all();
    for (const row of results) await sharePicture(env, ctx, row, false);
  } catch (error) {
    console.error('share pictures ahead:', error);
  }
}

/**
 * Someone pressed Share: the warm Worker (workers/warm) fetches the link's page
 * and pictures from beside Discord's servers, so the preview is in the caches
 * Discord reads from before the link is pasted. Answered at once; the warming
 * runs on after, and what it found is logged.
 */
async function postWarm(request, env, ctx) {
  const { code } = await body(request);
  if (typeof code !== 'string' || !SHARE_CODE.test(code)) throw new HttpError(400, 'That isn’t a share code.');
  if (env.WARM) {
    ctx.waitUntil(
      env.WARM.fetch(`https://warm/${code}`, { method: 'POST' })
        .then((response) => response.json())
        .then((report) => console.log('share warm:', JSON.stringify(report)))
        .catch((error) => console.error('share warm:', error)),
    );
  }
  return new Response(null, { status: 204 });
}

async function getSharePage(url, env, ctx, token) {
  const row = await sharedEntry(env, token, 'm.name, m.prerelease, p.text, e.svg, e.svg_hash, e.animated, e.credit_platform, e.credit_handle, e.credit_user_id, e.credit_also');
  if (!row) return null;
  // A drawing that moves also carries its video, once one has been made (scripts/share-videos.mjs).
  const hasVideo = row.animated && Boolean(await env.MEDIA?.head(shareVideoKey(row.svg_hash)).catch(() => null));
  // The preview's picture is asked for right after this page; start drawing it now.
  if (env.MEDIA) ctx.waitUntil(sharePicture(env, ctx, row, false).catch((error) => console.error('share picture:', error)));
  const page = sharePage({ origin: url.origin, token, model: row.name, prompt: row.text, credit: credit(row), size: pictureSize(row.svg), video: hasVideo ? videoSize(row.svg) : null, prerelease: Boolean(row.prerelease) });
  return new Response(page, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': await sharePageCsp(),
    },
  });
}

/**
 * The picture in a share link's preview, drawn once and then kept in the
 * bucket: the drawing in its own shape, or (`card`) on the wide card X wants.
 */
async function getSharePicture(env, ctx, token, card) {
  const row = await sharedEntry(env, token, 'e.svg, e.svg_hash');
  if (!row) throw new HttpError(404, 'No such SVG.');
  const png = await sharePicture(env, ctx, row, card);
  return new Response(png, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * A moving drawing's video, from the bucket (made on the owner's machine,
 * scripts/share-videos.mjs). `headers` is given for a request with a Range:
 * the bytes asked for, as 206.
 */
async function getShareVideo(env, token, headers = null) {
  const row = await sharedEntry(env, token, 'e.svg_hash');
  if (!row || !env.MEDIA) throw new HttpError(404, 'No such video.');
  const key = shareVideoKey(row.svg_hash);
  const object = headers ? await env.MEDIA.get(key, { range: headers }) : await env.MEDIA.get(key);
  if (!object) throw new HttpError(404, 'This SVG has no video.');
  const out = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=604800',
    'X-Content-Type-Options': 'nosniff',
  };
  if (object.range && headers) {
    const { offset = 0, length = object.size - offset } = object.range;
    return new Response(object.body, { status: 206, headers: { ...out, 'Content-Range': `bytes ${offset}-${offset + length - 1}/${object.size}`, 'Content-Length': String(length) } });
  }
  return new Response(object.body, { headers: { ...out, 'Content-Length': String(object.size) } });
}

// Pictures being drawn in this isolate, so a page fetch and the picture
// fetch right behind it share one render instead of racing two.
const drawing = new Map();

/**
 * A share picture's PNG bytes from the bucket, else drawn and kept there.
 * A detailed drawing (blurs, noise) takes seconds to draw, longer than a
 * link preview waits, so this also runs ahead of time: when a drawing's
 * share code is made, and when its share page is fetched.
 */
async function sharePicture(env, ctx, row, card) {
  const key = `share/${card ? 'v1' : 'own-v2'}/${row.svg_hash}.png`;
  if (drawing.has(key)) return drawing.get(key);
  const work = (async () => {
    const kept = await env.MEDIA?.get(key).then((object) => object?.arrayBuffer()).catch(() => null);
    if (kept) return kept;
    // Neither renderer could draw it when the cron tried: don't spend a
    // Chrome session on it again for every link fetch.
    if (await env.MEDIA?.head(`share/failed/${row.svg_hash}`).catch(() => null)) throw new HttpError(404, 'This SVG has no share picture.');
    const png = await sharePng(row.svg, card ? cardLayout(row.svg) : pictureLayout(row.svg), env.BROWSER);
    if (env.MEDIA) ctx.waitUntil(env.MEDIA.put(key, png, { httpMetadata: { contentType: 'image/png' } }).catch((error) => console.error(error)));
    return png;
  })().finally(() => drawing.delete(key));
  drawing.set(key, work);
  return work;
}

// How long the cron keeps starting share pictures before leaving the rest
// for its next run, ten minutes later.
const PICTURE_BUDGET_MS = 90_000;

/**
 * Draws the share pictures of live drawings that have none in the bucket yet,
 * newest first, so a link to a drawing that went live by any route (an
 * import, a partner's) has its preview ready. Drawn on
 * a link's first fetch instead, a detailed drawing takes longer than link
 * previews wait. A drawing neither resvg nor Chrome could draw is marked
 * (share/failed/<hash>) and not tried again, here or by its links.
 */
async function drawMissingSharePictures(env, ctx) {
  if (!env.MEDIA) return;
  const kept = new Set();
  for (const prefix of ['share/own-v2/', 'share/v1/', 'share/failed/']) {
    let cursor;
    do {
      const listed = await env.MEDIA.list({ prefix, cursor });
      for (const object of listed.objects) kept.add(object.key);
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor);
  }
  const { results } = await env.DB.prepare(
    `SELECT svg_hash FROM entries WHERE status = 'live' AND svg_hash IS NOT NULL GROUP BY svg_hash ORDER BY MAX(created_at) DESC`,
  ).all();
  const keys = (hash) => [`share/own-v2/${hash}.png`, `share/v1/${hash}.png`];
  const missing = results.filter(({ svg_hash: hash }) => !kept.has(`share/failed/${hash}`) && keys(hash).some((key) => !kept.has(key)));
  const started = Date.now();
  let drawn = 0;
  for (const { svg_hash: hash } of missing) {
    if (Date.now() - started > PICTURE_BUDGET_MS) break;
    const row = await env.DB.prepare(`SELECT svg, svg_hash FROM entries WHERE svg_hash = ? LIMIT 1`).bind(hash).first();
    try {
      for (const card of [false, true]) {
        if (kept.has(keys(hash)[card ? 1 : 0])) continue;
        await sharePicture(env, ctx, row, card); // kept in the bucket by sharePicture
      }
      drawn++;
    } catch (error) {
      console.error(`share picture for ${hash}:`, error);
      await env.MEDIA.put(`share/failed/${hash}`, String(error?.message ?? error)).catch(() => {});
    }
  }
  if (missing.length) console.log(`share pictures: drew ${drawn} of ${missing.length} missing`);
}

/* Votes ------------------------------------------------------------------ */

/**
 * The reasoning settings each model's live drawings were made at, most
 * common first: model id → ['xhigh', 'max']. Drawings whose setting isn't
 * known are left out, so a model can have none. `entryIds` narrows it to
 * the models that drew those entries.
 */
async function modelEfforts(env, entryIds = null) {
  const only = entryIds
    ? `AND model_id IN (SELECT model_id FROM entries WHERE id IN (${entryIds.map(() => '?').join(', ')}))`
    : '';
  const { results } = await env.DB.prepare(
    `SELECT model_id, effort, COUNT(*) AS n FROM entries
     WHERE status = 'live' AND effort IS NOT NULL AND model_id IS NOT NULL ${only}
     GROUP BY model_id, effort ORDER BY n DESC, effort`,
  )
    .bind(...(entryIds ?? []))
    .all();
  const byModel = new Map();
  for (const row of results) {
    if (!byModel.has(row.model_id)) byModel.set(row.model_id, []);
    byModel.get(row.model_id).push(row.effort);
  }
  return byModel;
}

/**
 * Who drew each side, with their current standing. The reads go out together:
 * the database is far from most voters, so each one waited on in turn costs a
 * full round trip.
 */
/** The address of the signed run a drawing came from, or null. */
function signedRun(proof) {
  if (!proof) return null;
  try {
    const { run } = JSON.parse(proof);
    return typeof run === 'string' && run.startsWith('https://github.com/') ? run : null;
  } catch {
    return null;
  }
}

async function reveal(env, matchup, outcome, ctx = null) {
  const pair = [matchup.left_entry, matchup.right_entry];
  const [gate, { results }, efforts, shares] = await Promise.all([
    boardGate(env),
    env.DB.prepare(
      `SELECT e.id, e.source, e.credit_platform, e.credit_handle, e.credit_user_id, e.credit_also,
              e.post_id, e.post_url, e.post_text, e.post_author, e.post_handle, e.post_date, e.post_checked_at,
              e.effort, e.animated, e.proof, m.id AS model_id, m.name, m.provider, m.prerelease, r.rating, r.rank, r.votes
       FROM entries e JOIN models m ON m.id = e.model_id
       LEFT JOIN ratings r ON r.model_id = m.id
       WHERE e.id IN (?, ?)`,
    )
      .bind(...pair)
      .all(),
    modelEfforts(env, pair),
    shareCodes(env, pair, ctx),
  ]);
  const side = (entryId) => {
    const row = results.find((r) => r.id === entryId);
    return {
      // `efforts` is every setting the model has live drawings at; `effort`
      // is the one this drawing was made at.
      model: { id: row.model_id, name: row.name, provider: row.provider, prerelease: Boolean(row.prerelease), efforts: efforts.get(row.model_id) ?? [] },
      effort: row.effort ?? null,
      // Made on GitHub by our workflow and signed (worker/attest.js): the run's address, for anyone to check.
      signed: signedRun(row.proof),
      rating: gate.open && row.votes >= PROVISIONAL_VOTES ? Math.round(row.rating) : null,
      rank: gate.open && row.votes >= PROVISIONAL_VOTES ? row.rank : null,
      credit: credit(row),
      post: post(row),
      // The link the Share button hands out (worker/share.js).
      share: shares.has(entryId) ? `/s/${shares.get(entryId)}` : null,
    };
  };
  return {
    outcome,
    left: side(matchup.left_entry),
    right: side(matchup.right_entry),
    board: { open: gate.open, votes: gate.votes, goal: gate.goal, perModel: gate.perModel, fewest: gate.fewest },
    // What this pair can be judged on next (POST /api/criteria).
    criteria: criteriaFor(results.some((row) => row.animated)),
  };
}

async function postVote(request, env, ctx) {
  if (votingPaused(env)) throw new HttpError(503, 'Voting is paused for a moment. Your vote wasn’t counted.', 'paused');
  // `picks` is optional: which SVG was better on each criterion, chosen before voting.
  const { matchup: matchupId, outcome, picks } = await body(request);
  if (typeof matchupId !== 'string' || !OUTCOMES.has(outcome)) throw new HttpError(400, 'That vote is missing something.');
  // Before anything touches the database: no pass, no vote.
  if (checkOn(env) && !(await hasPass(request, env))) {
    throw new HttpError(403, 'One moment: checking you’re not a robot.', 'check', { check: env.TURNSTILE_SITE_KEY });
  }

  // Everything the checks below need, read in one round trip. The counts are
  // keyed on the browser's own cookie, which has to match the matchup's voter
  // for the vote to go any further.
  const voterId = readVoter(request) ?? '';
  const { ipHash, netHash, asn } = await visitor(request, env);
  const votesSince = (column, value, ms) =>
    env.DB.prepare(`SELECT COUNT(*) AS n FROM votes WHERE ${column} = ? AND created_at > ?`).bind(value, ago(ms));
  const [found, prior, drawn, ...counts] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM matchups WHERE id = ?`).bind(matchupId),
    env.DB.prepare(`SELECT outcome FROM votes WHERE matchup_id = ?`).bind(matchupId),
    env.DB.prepare(
      `SELECT e.id, e.model_id, e.animated FROM matchups mu JOIN entries e ON e.id IN (mu.left_entry, mu.right_entry) WHERE mu.id = ?`,
    ).bind(matchupId),
    votesSince('voter_id', voterId, 60_000),
    votesSince('voter_id', voterId, 86_400_000),
    votesSince('ip_hash', ipHash, 60_000),
    votesSince('ip_hash', ipHash, 86_400_000),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM blocks WHERE key IN (?, ?, ?)`).bind(voterId, ipHash, netHash),
    // Has this address (under any cookie) or this browser already had its say on this pair?
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM votes v JOIN matchups mu ON mu.id = ?4
       WHERE ((v.ip_hash = ?1 AND v.created_at > ?3) OR v.voter_id = ?2) AND v.counted = 1
         AND ((v.left_entry = mu.left_entry AND v.right_entry = mu.right_entry)
           OR (v.left_entry = mu.right_entry AND v.right_entry = mu.left_entry))`,
    ).bind(ipHash, voterId, ago(ADDRESS_MEMORY_MS), matchupId),
  ]);

  const matchup = found.results[0];
  if (!matchup) throw new HttpError(410, 'That matchup has expired. Here’s a new one.', 'expired');
  if (voterId !== matchup.voter_id) {
    throw new HttpError(403, 'That matchup was dealt to another browser. Here’s a new one.', 'expired');
  }

  const existing = prior.results[0];
  if (existing) return json(await reveal(env, matchup, existing.outcome, ctx));

  const thinkMs = Date.now() - Date.parse(matchup.created_at);
  if (thinkMs > MATCHUP_TTL_MS) throw new HttpError(410, 'That matchup has expired. Here’s a new one.', 'expired');
  if (thinkMs < MIN_THINK_MS) throw new HttpError(429, 'Take a look at both SVGs first.', 'too_fast');

  const [voterMinute, voterDay, addressMinute, addressDay, blocks, repeats] = counts.map((answer) => answer.results[0].n);
  const addressPace = checkOn(env) ? ADDRESS_VOTES_PER_MINUTE : VOTES_PER_MINUTE;
  if (voterMinute >= VOTES_PER_MINUTE || addressMinute >= addressPace) {
    throw new HttpError(429, 'You’re voting faster than we can count. Wait a minute.', 'slow_down');
  }
  if (voterDay >= VOTER_VOTES_PER_DAY || addressDay >= ADDRESS_VOTES_PER_DAY) {
    throw new HttpError(429, 'That’s the limit for one day. Come back tomorrow.', 'slow_down');
  }
  // A voter, address or network that was voided (`npm run arena -- void`)
  // gets the same answers as anyone, but its votes are kept out of the count.
  // So does a second vote on a pair from one address or browser: a pair is
  // only dealt to them once, so this is someone working around the dealer.
  const uncounted = blocks > 0 ? 'blocked' : repeats > 0 ? 'address already judged this pair' : null;

  const models = drawn.results;
  const leftModel = models.find((m) => m.id === matchup.left_entry)?.model_id;
  const rightModel = models.find((m) => m.id === matchup.right_entry)?.model_id;
  if (!leftModel || !rightModel) throw new HttpError(410, 'One of those SVGs was withdrawn. Here’s a new matchup.', 'expired');

  const [a, b] = [leftModel, rightModel].sort();
  const leftIsA = leftModel === a;
  const winsA = (outcome === 'left' && leftIsA) || (outcome === 'right' && !leftIsA) ? 1 : 0;
  const winsB = outcome === 'left' || outcome === 'right' ? 1 - winsA : 0;
  const ties = outcome === 'tie' || outcome === 'both_bad' ? 1 : 0;

  const cast = now();
  const insertVote = env.DB.prepare(
    `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model,
                        outcome, voter_id, ip_hash, net_hash, asn, think_ms, counted, voided_at, void_note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    matchup.id, matchup.prompt_id, matchup.left_entry, matchup.right_entry, leftModel, rightModel,
    outcome, matchup.voter_id, ipHash, netHash, asn, thinkMs, uncounted ? 0 : 1, uncounted ? cast : null, uncounted, cast,
  );
  const tally = [
    env.DB.prepare(
      `INSERT INTO pair_counts (model_a, model_b, wins_a, wins_b, ties) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (model_a, model_b) DO UPDATE SET
         wins_a = wins_a + excluded.wins_a, wins_b = wins_b + excluded.wins_b, ties = ties + excluded.ties`,
    ).bind(a, b, winsA, winsB, ties),
    env.DB.prepare(`UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'votes_total'`),
  ];

  try {
    // One transaction: a vote that is stored is always counted exactly once.
    // Judgments by criterion ride along; one that makes no sense is dropped, not the vote.
    const judged = criteriaWrites(env, matchup.id, picks, models.some((m) => m.animated), cast, { strict: false });
    await env.DB.batch(uncounted ? [insertVote, ...judged] : [insertVote, ...tally, ...judged]);
  } catch (error) {
    // Two clicks raced; the first one stands.
    if (!String(error?.message).includes('UNIQUE')) throw error;
    const first = await env.DB.prepare(`SELECT outcome FROM votes WHERE matchup_id = ?`).bind(matchupId).first();
    return json(await reveal(env, matchup, first?.outcome ?? outcome, ctx));
  }

  // Keep the ratings shown in reveals fresh; refits are throttled. The count
  // this voter sees on their next page load includes this vote.
  ctx.waitUntil(refreshRatings(env).catch((error) => console.error(error)));
  if (!uncounted) forget(request, ctx, '/api/leaderboard');
  return json(await reveal(env, matchup, outcome, ctx));
}

/* Judging by criterion ---------------------------------------------------- */

/**
 * The statements that store `picks` ({ criterion id: 'left' | 'right' | 'tie' | null })
 * for a pair: a criterion sent again changes the answer and null takes it
 * back. Strict, a pick the pair can't have is an error; otherwise it is left out.
 */
function criteriaWrites(env, matchupId, picks, animated, cast, { strict = true } = {}) {
  const bad = (message) => {
    if (strict) throw new HttpError(400, message);
  };
  if (!picks || typeof picks !== 'object' || Array.isArray(picks)) return [];
  const allowed = new Set(criteriaFor(animated));
  const writes = [];
  for (const [criterion, outcome] of Object.entries(picks)) {
    if (!allowed.has(criterion)) bad('That pair can’t be judged on that.');
    else if (outcome === null) {
      writes.push(env.DB.prepare(`DELETE FROM criteria_votes WHERE matchup_id = ? AND criterion = ?`).bind(matchupId, criterion));
    } else if (CRITERION_OUTCOMES.has(outcome)) {
      writes.push(
        env.DB.prepare(
          `INSERT INTO criteria_votes (matchup_id, criterion, outcome, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (matchup_id, criterion) DO UPDATE SET outcome = excluded.outcome, created_at = excluded.created_at`,
        ).bind(matchupId, criterion, outcome, cast),
      );
    } else bad('That judgment is missing something.');
  }
  return writes;
}

/**
 * After a vote: which SVG was better on each criterion, `picks` being
 * { criterion id: 'left' | 'right' | 'tie' | null }. Only the browser that
 * cast the vote can add to it, and only for a while. Sending a criterion
 * again changes the answer; null takes it back.
 */
async function postCriteria(request, env) {
  if (votingPaused(env)) throw new HttpError(503, 'Voting is paused for a moment.', 'paused');
  const { matchup: matchupId, picks } = await body(request);
  if (typeof matchupId !== 'string' || !picks || typeof picks !== 'object' || Array.isArray(picks)) {
    throw new HttpError(400, 'That judgment is missing something.');
  }
  const [found, moving] = await env.DB.batch([
    env.DB.prepare(`SELECT voter_id, created_at FROM votes WHERE matchup_id = ?`).bind(matchupId),
    env.DB.prepare(
      `SELECT MAX(e.animated) AS animated FROM votes v JOIN entries e ON e.id IN (v.left_entry, v.right_entry) WHERE v.matchup_id = ?`,
    ).bind(matchupId),
  ]);
  const vote = found.results[0];
  if (!vote) throw new HttpError(409, 'Vote on the pair first.', 'no_vote');
  if ((readVoter(request) ?? '') !== vote.voter_id) throw new HttpError(403, 'That pair was judged in another browser.', 'expired');
  if (Date.now() - Date.parse(vote.created_at) > CRITERIA_WINDOW_MS) throw new HttpError(410, 'That pair is closed now.', 'expired');

  const writes = criteriaWrites(env, matchupId, picks, Boolean(moving.results[0]?.animated), now());
  if (!writes.length) throw new HttpError(400, 'That judgment is missing something.');
  await env.DB.batch(writes);
  return json({ saved: writes.length });
}

/**
 * What GET /api/criteria answers with: every listed model's record on each
 * criterion, from the judgments of the votes the ratings are fitted from.
 * Closed while the leaderboard is.
 */
async function criteriaBoard(env) {
  const board = await leaderboard(env);
  if (board.locked) return board;
  const { results } = await env.DB.prepare(CRITERIA_COUNTS).all();
  const records = tally(results);
  return {
    criteria: criteriaList(),
    showFrom: CRITERIA_MIN_JUDGMENTS,
    judgments: results.reduce((sum, row) => sum + row.n, 0),
    models: board.models.map(({ id, name, provider, prerelease, provisional, rank, rating }) => ({
      id, name, provider, prerelease, provisional, rank, rating, criteria: records.get(id) ?? {},
    })),
  };
}

/* Leaderboard ------------------------------------------------------------ */

async function readMeta(env) {
  // Only the keys read here: never the salt or a signing secret.
  const { results } = await env.DB.prepare(
    `SELECT key, value FROM meta WHERE key IN ('votes_total', 'ratings_votes', 'ratings_at', 'board_opened_at')`,
  ).all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

/** Refits the ratings if votes or models have changed since the last fit. */
async function refreshRatings(env, { force = false } = {}) {
  const [meta, counts] = await Promise.all([
    readMeta(env),
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM models) AS models, (SELECT COUNT(*) FROM ratings) AS ratings`).first(),
  ]);
  const current = meta.ratings_votes === meta.votes_total && counts.models === counts.ratings;
  const recent = meta.ratings_at && Date.now() - Date.parse(meta.ratings_at) < RATINGS_MIN_AGE_MS;
  if (!force && (current || (recent && counts.ratings > 0))) return;

  const [models, pairs] = await env.DB.batch([
    env.DB.prepare(`SELECT id FROM models`),
    env.DB.prepare(`SELECT model_a, model_b, wins_a, wins_b, ties FROM pair_counts`),
  ]);
  const rows = rate(
    models.results.map((m) => m.id),
    pairs.results.map((p) => ({ a: p.model_a, b: p.model_b, winsA: p.wins_a, winsB: p.wins_b, ties: p.ties })),
    { minVotes: PROVISIONAL_VOTES, seed: Number(meta.votes_total) || 1 },
  );

  const setMeta = env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ratings`),
    ...rows.map((r) =>
      env.DB.prepare(
        `INSERT INTO ratings (model_id, rating, low, high, rank, votes, wins, losses, ties) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(r.id, r.rating, r.low, r.high, r.rank, r.votes, r.wins, r.losses, r.ties),
    ),
    setMeta.bind('ratings_votes', meta.votes_total ?? '0'),
    setMeta.bind('ratings_at', now()),
  ]);
}

// The standings stay closed until there are enough votes to trust them: the
// ratings of a few dozen votes swing on every new one, and a table that
// reorders itself daily invites the wrong reading. Until then the site shows
// how close it is and asks for votes. LEADERBOARD_OPEN = "1" opens it early.
//
// At 150 votes a model the 95% intervals were about 110 points wide, wider
// than the gaps between neighbors. 1,000 votes with at least 100 for every
// model narrows them to about 75 with five models, and leaves room for more.
//
// Once open it stays open: a model added later starts out marked provisional
// on the table, instead of closing the whole leaderboard again.
const OPENS_AT_VOTES = 1000;
const OPENS_AT_VOTES_PER_MODEL = 100;

/** Whether the standings are public yet, and how far the votes have to go. */
async function boardGate(env) {
  const [meta, fewest] = await Promise.all([
    readMeta(env),
    env.DB.prepare(
      `SELECT COUNT(*) AS models, MIN(COALESCE(r.votes, 0)) AS fewest
       FROM models m LEFT JOIN ratings r ON r.model_id = m.id
       WHERE m.active = 1 AND EXISTS (SELECT 1 FROM entries e WHERE e.model_id = m.id)`,
    ).first(),
  ]);
  const votes = Number(meta.votes_total ?? 0);
  const least = Number(fewest?.fewest ?? 0);
  const reached = votes >= OPENS_AT_VOTES && least >= OPENS_AT_VOTES_PER_MODEL;
  if (reached && !meta.board_opened_at) {
    await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('board_opened_at', ?)`).bind(now()).run();
  }
  const open = env.LEADERBOARD_OPEN === '1' || Boolean(meta.board_opened_at) || reached;
  return { open, votes, goal: OPENS_AT_VOTES, perModel: OPENS_AT_VOTES_PER_MODEL, fewest: least, models: Number(fewest?.models ?? 0) };
}

// The standings are open data (robots.txt and /llms.txt point to them), so
// any page may read them: the Hugging Face Space shows them from there.
const getLeaderboard = async (env) => json(await leaderboard(env), 200, { 'Access-Control-Allow-Origin': '*' });

/** What /api/leaderboard answers with; also what worker/seo.js writes into the pages. */
async function leaderboard(env) {
  await refreshRatings(env);
  const gate = await boardGate(env);
  if (!gate.open) {
    const { open, ...progress } = gate;
    return { locked: true, ...progress };
  }
  // A model with no votes has nothing to show yet: it's counted, not listed.
  const [meta, { results }, waiting, efforts] = await Promise.all([
    readMeta(env),
    env.DB.prepare(
      `SELECT m.id, m.name, m.provider, m.active, m.prerelease, r.rating, r.low, r.high, r.rank, r.votes, r.wins, r.losses, r.ties
       FROM ratings r JOIN models m ON m.id = r.model_id AND m.active = 1
       WHERE r.votes > 0
       ORDER BY (r.votes >= ?) DESC, r.rating DESC`,
    )
      .bind(PROVISIONAL_VOTES)
      .all(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM ratings r JOIN models m ON m.id = r.model_id AND m.active = 1 WHERE r.votes = 0`).first(),
    modelEfforts(env),
  ]);

  return {
    updatedAt: meta.ratings_at ?? null,
    votes: Number(meta.votes_total ?? 0),
    method: { model: 'bradley-terry', scale: SCALE, base: BASE, center: INIT_RATING, bootstrapRounds: BOOTSTRAP_ROUNDS, interval: 0.95 },
    provisionalBelow: PROVISIONAL_VOTES,
    waiting: waiting.n,
    models: results.map((r) => ({
      id: r.id,
      name: r.name,
      provider: r.provider,
      prerelease: Boolean(r.prerelease),
      efforts: efforts.get(r.id) ?? [],
      active: Boolean(r.active),
      provisional: r.votes < PROVISIONAL_VOTES,
      rank: r.votes < PROVISIONAL_VOTES ? null : r.rank,
      rating: Math.round(r.rating * 10) / 10,
      low: Math.round(r.low * 10) / 10,
      high: Math.round(r.high * 10) / 10,
      votes: r.votes,
      wins: r.wins,
      losses: r.losses,
      ties: r.ties,
    })),
  };
}

/* Credits ---------------------------------------------------------------- */

/** Accepts "@name", "name" or a profile link; returns what goes in the credit. */
// Characters that have no business in a name and can rewrite a terminal or
// reorder text: C0 and C1 controls, DEL, and the bidirectional overrides.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export function parseCredit(platform, handle, userId) {
  if (!platform && !handle) return null;
  const text = String(handle ?? '').trim();
  if (CONTROL.test(text)) throw new HttpError(400, 'Names can’t contain control characters.', 'credit');
  if (platform === 'x') {
    const name = text.replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(name)) {
      throw new HttpError(400, 'That doesn’t look like an X handle. Use the name after the @, like vectorbench.', 'credit');
    }
    return { platform, handle: name, userId: null };
  }
  if (platform === 'discord') {
    const name = text.replace(/^@/, '');
    if (!/^(?:[a-z0-9_.]{2,32}|[^@#:\s][^@#:]{0,30}[^@#:\s]#\d{4})$/.test(name) || name.includes('..')) {
      throw new HttpError(400, 'That doesn’t look like a Discord username. Use the one on your profile, like vector.bench.', 'credit');
    }
    const id = String(userId ?? '').trim().replace(/^https?:\/\/discord(?:app)?\.com\/users\//i, '');
    if (id && !/^\d{17,20}$/.test(id)) {
      throw new HttpError(400, 'A Discord user ID is 17 to 20 digits. Leave it empty if you don’t have it.', 'credit');
    }
    return { platform, handle: name, userId: id || null };
  }
  throw new HttpError(400, 'Choose X or Discord for your credit, or leave it off.', 'credit');
}

/**
 * Whether the sender ticked "Add it to the open dataset": 1 only for a plain
 * yes, so a missing or odd value never counts as permission.
 */
const openData = (data) => (data.openData === true ? 1 : 0);

/* Signing in --------------------------------------------------------------- */

// Applying to be a partner, and sending drawings from /partners, need a
// Google or Discord sign-in. A sign-in is a signed cookie and nothing else:
// there is no accounts table and no provider token is kept. What the cookie
// says is only written to the database when someone applies (partners).
//
// Where a sign-in comes back to when it doesn't say, and where it lands if
// it fails.
const SIGNIN_PAGE = '/partners';

let cookieSecret;

/**
 * What the sign-in cookies are signed with: the SESSION_SECRET secret
 * (worker/apply.js derives a separate key from it for each kind of cookie,
 * so nothing signed here means anything elsewhere).
 *
 * Live (OWNER_EMAIL set) there is no fallback: IP_SALT is also in database
 * backups from before 16 November 2026, and a key kept in the database is
 * in every backup, so either would let a backup's holder sign in as the
 * owner. Elsewhere (staging, local development, tests) it falls back to
 * legacySecret.
 */
async function signingSecret(env) {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (env.OWNER_EMAIL) throw new Error('The SESSION_SECRET secret is not set (RUNBOOK.md, "Secrets").');
  return legacySecret(env);
}

/**
 * The key the first share links (19-20 November 2026) were signed with:
 * the IP_SALT of the time, kept as the SHARE_LEGACY_SECRET secret since the
 * salt was rotated on 1 December. Without either (local development, tests)
 * one is made up and kept in the database, like the salt. Those links only
 * name a public drawing, so reading them with a key that has leaked costs
 * nothing.
 */
async function legacySecret(env) {
  if (env.SHARE_LEGACY_SECRET || env.IP_SALT) return env.SHARE_LEGACY_SECRET || env.IP_SALT;
  if (!cookieSecret) {
    await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('session_secret', ?)`).bind(randomHex(32)).run();
    cookieSecret = (await env.DB.prepare(`SELECT value FROM meta WHERE key = 'session_secret'`).first()).value;
  }
  return cookieSecret;
}

function authCookie(name, value, maxAge, path, url) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

const sessionCookie = (value, url) => authCookie('vb_session', value, value ? SESSION_MS / 1000 : 0, '/api/', url);
const stateCookie = (value, url) => authCookie('vb_oauth', value, value ? STATE_MS / 1000 : 0, '/api/auth/', url);

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 302, headers });
}

// The address the provider sends the browser back to. It has to be listed,
// exactly, in the provider's settings for our app. It follows the host the
// request came to, so the live site and staging each use their own. Under
// `wrangler dev` every request presents as vectorbench.ai, so there the
// AUTH_ORIGIN variable (in .dev.vars: http://localhost:8788) says where the
// browser really is.
const callbackAddress = (url, env, provider) => `${env.AUTH_ORIGIN || url.origin}/api/auth/${provider}/callback`;

async function startSignIn(url, env, provider) {
  if (!available(env, provider)) throw new HttpError(503, 'Signing in that way isn’t switched on.', 'unavailable');
  const wanted = url.searchParams.get('return') ?? '';
  // Only ever back to one of our own pages.
  const back = /^\/[a-z0-9-]{1,40}(?:\/[a-z0-9-]{1,40})?$/.test(wanted) ? wanted : SIGNIN_PAGE;
  const state = randomToken();
  const verifier = randomToken();
  const cookie = await seal(await signingSecret(env), 'oauth', { p: provider, s: state, v: verifier, r: back }, STATE_MS);
  const to = authorizeUrl(provider, {
    clientId: PROVIDERS[provider].keys(env).id,
    redirectUri: callbackAddress(url, env, provider),
    state,
    challenge: await pkceChallenge(verifier),
  });
  return redirect(to, [stateCookie(cookie, url)]);
}

/**
 * The provider has sent the browser back. Whatever goes wrong, the visitor
 * lands on the page the sign-in began on (/partners, if that isn't known)
 * with the same calm message; the reason goes to the log.
 */
async function finishSignIn(request, url, env, provider) {
  let failed = redirect(`${SIGNIN_PAGE}#signin-failed`, [stateCookie('', url)]);
  try {
    const secret = await signingSecret(env);
    const begun = await unseal(secret, 'oauth', readCookie(request, 'vb_oauth', '[A-Za-z0-9_.-]{1,3200}'));
    // Back to the page the sign-in began on (/partners, or /dash for the owner), with the message.
    if (begun?.r) failed = redirect(`${begun.r}#signin-failed`, [stateCookie('', url)]);
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    // The state must be the one this browser was sent off with: a link made
    // by someone else can't sign a visitor in as them.
    if (!begun || begun.p !== provider || !state || state !== begun.s || !code || !available(env, provider)) return failed;
    const keys = PROVIDERS[provider].keys(env);
    const who = await identify(provider, {
      clientId: keys.id,
      clientSecret: keys.secret,
      code,
      verifier: begun.v,
      redirectUri: callbackAddress(url, env, provider),
    });
    const session = await seal(
      secret,
      'session',
      { p: who.provider, s: who.subject, e: readEmail(who.email), v: who.emailVerified ? 1 : 0, n: who.name, d: who.discordHandle },
      SESSION_MS,
    );
    const cookies = [sessionCookie(session, url), stateCookie('', url)];
    // The owner's sign-in also opens /dash on this browser (worker/dash.js).
    if (isOwner({ ...who, email: readEmail(who.email) }, env)) cookies.push(await ownerCookie(secret, who, url));
    return redirect(begun.r ?? SIGNIN_PAGE, cookies);
  } catch (error) {
    console.error(`${provider} sign-in failed:`, error);
    return failed;
  }
}

function postSignOut(url) {
  // The owner's /dash cookie goes too, so signing out on a shared browser closes the dashboard.
  const response = json({ me: null }, 200, { 'Set-Cookie': sessionCookie('', url) });
  response.headers.append('Set-Cookie', authCookie('vb_owner', '', 0, '/', url));
  return response;
}

/** The address a sign-in gave, in lower case; null if it isn't one worth trying to send to. */
export function readEmail(text) {
  const email = String(text ?? '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"',;]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) ? email : null;
}

/** Who is signed in, from their cookie; null if nobody is. */
async function signedIn(request, env) {
  const value = readCookie(request, 'vb_session', '[A-Za-z0-9_.-]{1,3200}');
  const session = value ? await unseal(await signingSecret(env), 'session', value) : null;
  if (!session || !PROVIDERS[session.p] || typeof session.s !== 'string') return null;
  return {
    provider: session.p,
    subject: session.s,
    email: session.e ?? null,
    emailVerified: Boolean(session.v && session.e),
    name: session.n ?? null,
    discordHandle: session.d ?? null,
  };
}

async function requireSignIn(request, env) {
  const me = await signedIn(request, env);
  if (!me) throw new HttpError(401, 'Sign in first.', 'signin');
  return me;
}

/** Which ways of signing in are switched on, so only those buttons are offered. */
const providersOn = (env) => ({ google: available(env, 'google'), discord: available(env, 'discord') });

/** Who is signed in, as the page shows them; null if nobody is. */
const meView = (me) => me && { provider: me.provider, name: me.name, email: me.email, emailVerified: me.emailVerified, discordHandle: me.discordHandle };

/* Partners ---------------------------------------------------------------- */

// Someone signs in with Google or Discord on /partners, says who to credit
// and sends drawings from that page. The drawings wait: we decide on the
// person by hand (`npm run arena -- partners`), then on their drawings. Once
// approved they can also get a partner key, to send from a script.
const PARTNERS_PAGE = '/partners';
const KEY_EVERY_MS = 5 * 60 * 1000;
const PARTNER_DRAWINGS_PER_DAY = 500;
const PARTNER_DRAWINGS_PER_DAY_NEW = 120;
const PENDING_APPLICATIONS_LIMIT = 2000;
// A declined application is deleted this long after the decision.
const DECLINED_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

// A few lines of someone's own words: line breaks are fine, other control
// characters and the bidirectional overrides are not.
const UNPRINTABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

function answer(value, { field, min, max, tooShort }) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (UNPRINTABLE.test(text)) throw new HttpError(400, 'That has characters in it we can’t keep. Use plain text.', field);
  if (text.length < min) throw new HttpError(400, tooShort, field);
  if (text.length > max) throw new HttpError(400, `Keep that to ${max.toLocaleString('en-US')} characters.`, field);
  return text;
}

const partnerOf = (env, me) => env.DB.prepare(`SELECT * FROM partners WHERE provider = ? AND subject = ?`).bind(me.provider, me.subject).first();

const listedModels = async (env) => (await env.DB.prepare(`SELECT id, name, provider, active FROM models ORDER BY name`).all()).results;

/** A partner application as its owner sees it. */
function partnerView(row) {
  if (!row) return null;
  return {
    status: row.status,
    creditPlatform: row.credit_platform,
    creditHandle: row.credit_handle,
    setup: row.setup,
    links: row.links ?? '',
    // Where the decision is sent, if anywhere.
    email: row.email_verified ? row.email : null,
    sentAt: row.created_at,
    canGetKey: row.status === 'approved',
    hasKey: Boolean(row.key_hash),
  };
}

async function getPartnerApplication(request, env) {
  const me = await signedIn(request, env);
  return json({
    providers: providersOn(env),
    me: meView(me),
    application: me ? partnerView(await partnerOf(env, me)) : null,
  });
}

async function postPartnerApplication(request, env) {
  const me = await requireSignIn(request, env);
  const data = await body(request);

  // A drawing's credit is the applicant's own name: someone signed in with
  // Discord who picks Discord is credited as that account, not one they type.
  const own = data.creditPlatform === 'discord' && me.provider === 'discord';
  if (!['x', 'discord'].includes(data.creditPlatform)) throw new HttpError(400, 'Choose X or Discord for your credit.', 'credit');
  if (!own && !String(data.creditHandle ?? '').trim()) {
    throw new HttpError(400, data.creditPlatform === 'x' ? 'Enter your X handle.' : 'Enter your Discord username.', 'credit');
  }
  const who = own ? parseCredit('discord', me.discordHandle, me.subject) : parseCredit(data.creditPlatform, data.creditHandle, null);
  const setup = answer(data.setup, { field: 'setup', min: 0, max: 2000 });
  const links = answer(data.links, { field: 'links', min: 0, max: 500 }) || null;

  const existing = await partnerOf(env, me);
  if (existing && existing.status !== 'pending') {
    throw new HttpError(409, 'Your application has been decided, so it can’t be changed.', 'decided', { application: partnerView(existing) });
  }
  if (!existing) {
    const queue = await env.DB.prepare(`SELECT COUNT(*) AS n FROM partners WHERE status = 'pending'`).first();
    if (queue.n >= PENDING_APPLICATIONS_LIMIT) {
      throw new HttpError(503, 'We have more applications than we can read right now. Try again in a few days.', 'queue_full');
    }
  }

  const at = now();
  await env.DB.prepare(
    `INSERT INTO partners (id, provider, subject, email, email_verified, name, discord_handle,
                           credit_platform, credit_handle, credit_user_id, setup, links, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
     ON CONFLICT (provider, subject) DO UPDATE SET
       email = excluded.email, email_verified = excluded.email_verified, name = excluded.name, discord_handle = excluded.discord_handle,
       credit_platform = excluded.credit_platform, credit_handle = excluded.credit_handle, credit_user_id = excluded.credit_user_id,
       setup = excluded.setup, links = excluded.links, updated_at = excluded.updated_at
     WHERE partners.status = 'pending'`,
  )
    .bind(
      newId(), me.provider, me.subject, me.email, me.emailVerified ? 1 : 0, me.name, me.discordHandle,
      who.platform, who.handle, who.userId, setup, links, at,
    )
    .run();
  return json({ application: partnerView(await partnerOf(env, me)) }, existing ? 200 : 201);
}

/**
 * Issues an approved partner's key. Only its hash is stored, so this answer
 * is the one time it is seen; asking again replaces it, which is how a lost
 * key is replaced and a leaked one switched off.
 */
async function postPartnerKey(request, env) {
  const me = await requireSignIn(request, env);
  const partner = await partnerOf(env, me);
  if (partner?.status !== 'approved') throw new HttpError(403, 'There’s no key to give yet: your application hasn’t been approved.', 'not_approved');

  // One key every few minutes is plenty for replacing a lost one, and keeps
  // a stolen sign-in from cycling keys.
  if (partner.key_issued_at && Date.parse(partner.key_issued_at) > Date.now() - KEY_EVERY_MS) {
    throw new HttpError(429, 'A key was issued a moment ago. Use that one, or try again in a few minutes.', 'slow_down');
  }

  const key = newPartnerKey();
  const at = now();
  // Only for a partner still approved and still on the key we read, so two
  // requests at once can't both leave a working key.
  const claimed = await env.DB.prepare(
    `UPDATE partners SET key_hash = ?1, key_issued_at = ?2, updated_at = ?2 WHERE id = ?3 AND status = 'approved' AND key_hash IS ?4`,
  )
    .bind(await hashPartnerKey(key), at, partner.id, partner.key_hash)
    .run();
  if (!claimed.meta.changes) throw new HttpError(409, 'A key was just issued for you in another tab. Use that one.', 'conflict');
  return json({ key }, 201);
}

/**
 * The approved partner a request comes from: by its partner key if it
 * carries one (a script), else by its sign-in (the page). 401 without either.
 */
async function partnerFor(request, env) {
  const header = request.headers.get('Authorization');
  if (header) {
    const key = readPartnerKey(header);
    const partner = key && (await env.DB.prepare(`SELECT * FROM partners WHERE key_hash = ?`).bind(await hashPartnerKey(key)).first());
    if (!partner || partner.status !== 'approved') {
      throw new HttpError(401, 'That partner key isn’t one we know, or it has been replaced. Get a new one at vectorbench.ai/partners.', 'key');
    }
    // Recorded at most once an hour, so a batch of uploads isn't a batch of writes.
    if (!partner.last_used_at || Date.parse(partner.last_used_at) < Date.now() - 3_600_000) {
      await env.DB.prepare(`UPDATE partners SET last_used_at = ? WHERE id = ?`).bind(now(), partner.id).run();
    }
    return partner;
  }
  const me = await signedIn(request, env);
  if (!me) throw new HttpError(401, 'Sign in first.', 'signin');
  // Signed in, someone can send before we've decided on them: their drawings
  // wait, and are dealt only once they are approved (currentPool).
  const partner = await partnerOf(env, me);
  if (!partner) throw new HttpError(403, 'Say who to credit your SVGs to first.', 'no_credit');
  if (!['approved', 'pending'].includes(partner.status)) throw new HttpError(403, 'Sending is switched off for you.', 'not_approved');
  return partner;
}

/** The models, the prompts, and what this partner has sent so far, by model. */
async function getPartnerMe(request, env) {
  // Someone signed in who hasn't sent anything yet gets the lists too, to send with.
  const fresh = !request.headers.get('Authorization') && (await signedIn(request, env));
  const partner = fresh && !(await partnerOf(env, fresh)) ? null : await partnerFor(request, env);
  const [models, prompts, drawings] = await Promise.all([
    listedModels(env),
    env.DB.prepare(`SELECT id, text FROM prompts WHERE active = 1 ORDER BY created_at, id`).all(),
    partner
      ? env.DB.prepare(`SELECT id, model_id, prompt_id, status, created_at FROM entries WHERE partner_id = ? ORDER BY created_at`).bind(partner.id).all()
      : { results: [] },
  ]);
  const sent = new Map();
  for (const d of drawings.results) {
    if (!sent.has(d.model_id)) sent.set(d.model_id, []);
    sent.get(d.model_id).push({ id: d.id, prompt: d.prompt_id, status: d.status, createdAt: d.created_at });
  }
  return json({
    partner: partner && { id: partner.id, status: partner.status, credit: credit(partner) },
    models: models.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name, provider: m.provider })),
    prompts: prompts.results,
    sent: [...sent].map(([model, list]) => ({ model, drawings: list })),
  });
}

/** The record of one model at one setting from one partner, made the first time it's sent under. */
async function setFor(env, partner, set) {
  const text = JSON.stringify(set.params);
  const found = await env.DB.prepare(`SELECT id FROM partner_setups WHERE partner_id = ? AND model_id = ? AND effort = ? AND params = ?`)
    .bind(partner.id, set.model, set.effort, text)
    .first();
  if (found) return found.id;
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM partner_setups WHERE partner_id = ?`).bind(partner.id).first();
  if (count.n >= 200) throw new HttpError(429, 'That’s a lot of different settings. Write to us if you need more.', 'slow_down');
  const id = newId();
  await env.DB.prepare(`INSERT INTO partner_setups (id, partner_id, model_id, effort, params, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, partner.id, set.model, set.effort, text, now())
    .run();
  return id;
}

async function postPartnerDrawing(request, env) {
  const partner = await partnerFor(request, env);
  const data = await body(request);

  let set;
  let run;
  // A drawing `vectorbench draw` made on GitHub comes signed: then the reasoning
  // setting is the one the run asked at, whatever was typed here.
  let signed = null;
  try {
    set = readSet(data, { models: await listedModels(env) });
    run = readRun(data);
    if (data.attestation != null || data.record != null) {
      signed = await readSigned(data, { verify: verifyAttestation, digest: sha256 });
      set = { ...set, effort: signed.effort, params: { ...set.params, madeWith: `vectorbench ${signed.proof.package ?? ''} on GitHub, signed`.replace('  ', ' ') } };
    }
  } catch (error) {
    if (error instanceof SetupError) throw new HttpError(400, error.message, error.field);
    throw error;
  }
  const prompt = await env.DB.prepare(`SELECT id FROM prompts WHERE id = ? AND active = 1`).bind(String(data.prompt ?? '')).first();
  if (!prompt) throw new HttpError(400, 'That isn’t one of the prompts. The ids are in prompts.json.', 'prompt');
  let drawing;
  try {
    drawing = cleanSvg(data.svg);
  } catch (error) {
    if (error instanceof SvgError) throw new HttpError(400, error.message, 'svg');
    throw error;
  }

  const [day, queue] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM entries WHERE partner_id = ? AND created_at > ?`).bind(partner.id, ago(86_400_000)),
    // Counted per partner standing, so throwaway applicants can only fill
    // the queue for other applicants, never for approved partners.
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM entries e JOIN partners p ON p.id = e.partner_id WHERE e.status = 'pending' AND p.status = ?`,
    ).bind(partner.status),
  ]);
  // Someone we haven't decided on yet can send a few models' worth a day.
  const perDay = partner.status === 'approved' ? PARTNER_DRAWINGS_PER_DAY : PARTNER_DRAWINGS_PER_DAY_NEW;
  if (day.results[0].n >= perDay) throw new HttpError(429, `You can send ${perDay} SVGs a day. Send the rest tomorrow.`, 'slow_down');
  if (queue.results[0].n >= PENDING_LIMIT) throw new HttpError(503, 'We have more SVGs waiting for review than we can look at. Try again in a few days.', 'queue_full');

  const hash = await sha256(drawing.svg);
  const taken = await env.DB.batch([
    env.DB.prepare(`SELECT 1 FROM entries WHERE svg_hash = ?`).bind(hash),
    env.DB.prepare(`SELECT 1 FROM entries WHERE partner_id = ? AND model_id = ? AND prompt_id = ?`).bind(partner.id, set.model, prompt.id),
  ]);
  if (taken[0].results.length) throw new HttpError(409, 'That exact SVG is already on VectorBench.', 'same_svg');
  if (taken[1].results.length) throw new HttpError(409, `You’ve already sent an SVG of ${prompt.id} from this model. The first answer stands.`, 'duplicate');

  const setId = await setFor(env, partner, set);
  const id = newId();
  const at = now();
  // The first answer stands: one drawing per partner, model and prompt,
  // whatever became of it. Checked again here, so two sends at once keep one.
  const inserted = await env.DB.prepare(
    `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, partner_id, setup_id,
                          credit_platform, credit_handle, credit_user_id, effort, run, created_at, dataset_ok, proof)
     SELECT ?1, ?2, ?3, ?4, ?5, 'pending', 'community', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15
     WHERE NOT EXISTS (SELECT 1 FROM entries WHERE partner_id = ?6 AND model_id = ?3 AND prompt_id = ?2)
       AND NOT EXISTS (SELECT 1 FROM entries WHERE svg_hash = ?5)`,
  )
    .bind(
      id, prompt.id, set.model, drawing.svg, hash, partner.id, setId,
      partner.credit_platform, partner.credit_handle, partner.credit_user_id, effortLabel(set.effort),
      Object.keys(run).length ? JSON.stringify(run) : null, at, openData(data), signed ? JSON.stringify(signed.proof) : null,
    )
    .run();
  if (!inserted.meta.changes) throw new HttpError(409, `You’ve already sent an SVG of ${prompt.id} from this model. The first answer stands.`, 'duplicate');
  return json({ drawing: { id, prompt: prompt.id, model: set.model, status: 'pending', signed: Boolean(signed), createdAt: at } }, 201);
}

/**
 * Emails partner applicants whose application has been decided, once each.
 * Only an address the provider has verified is written to; anyone else
 * finds out when they next sign in on /partners. (Staging has no EMAIL
 * binding.)
 */
async function notifyPartners(env) {
  if (!env.EMAIL) return;
  const { results } = await env.DB.prepare(
    `SELECT id, email, status, name, credit_platform, credit_handle FROM partners
     WHERE status IN ('approved', 'declined') AND notified_at IS NULL AND email_verified = 1 AND email IS NOT NULL
     ORDER BY decided_at LIMIT 20`,
  ).all();
  for (const partner of results) {
    // Claimed before sending, so two runs of the cron send one email.
    const claimed = await env.DB.prepare(`UPDATE partners SET notified_at = ? WHERE id = ? AND notified_at IS NULL`).bind(now(), partner.id).run();
    if (!claimed.meta.changes) continue;
    const { subject, text } = partnerNotice({ status: partner.status, link: `${SITE}${PARTNERS_PAGE}`, partner });
    try {
      await env.EMAIL.send({ from: ASK_FROM, replyTo: ASK_REPLY_TO, to: partner.email, subject, text });
    } catch (error) {
      console.error(`decision email for partner ${partner.id} failed:`, error);
    }
  }
}

/* Sources ---------------------------------------------------------------- */

async function getSources(env) {
  const [counts, people] = await env.DB.batch([
    env.DB.prepare(`SELECT source, COUNT(*) AS n FROM entries WHERE status = 'live' GROUP BY source`),
    env.DB.prepare(
      `SELECT credit_platform, credit_handle, MAX(credit_user_id) AS credit_user_id, COUNT(*) AS drawings
       FROM entries WHERE status = 'live' AND credit_handle IS NOT NULL
       GROUP BY credit_platform, credit_handle ORDER BY drawings DESC, credit_handle LIMIT 300`,
    ),
  ]);
  const by = Object.fromEntries(counts.results.map((r) => [r.source, r.n]));
  return json(
    {
      drawings: { house: by.house ?? 0, community: by.community ?? 0 },
      contributors: people.results.map((row) => ({ ...credit(row), drawings: row.drawings })),
    },
    200,
    { 'Cache-Control': 'public, max-age=60' },
  );
}

/* X posts ---------------------------------------------------------------- */

async function getPost(url) {
  try {
    // X's answer is cached at the edge, so a popular link costs one lookup an hour.
    const found = await fetchPost(url.searchParams.get('url'), (target, init) => fetch(target, { ...init, cf: { cacheTtl: 3600, cacheEverything: true } }));
    return json(found, 200, { 'Cache-Control': 'public, max-age=3600' });
  } catch (error) {
    if (error instanceof PostError) throw new HttpError(400, error.message, 'post');
    throw error;
  }
}

/* Page views ------------------------------------------------------------- */

const PAGE_VIEW_ROWS_PER_DAY = 2000;
const PAGE_VIEW_DAYS = 400;
const COUNTED_PATHS = new Set(['/', '/arena', '/leaderboard', '/method', '/independence', '/sponsors', '/labs', '/faq', '/sources', '/privacy', '/terms', '/preview', '/partners', '/partners/submit']);

async function postHit(request, url, env) {
  const data = await body(request);
  // The model pages (worker/seo.js) are counted together: the path is whatever
  // the request says, and a row for each would let anyone make up rows.
  const path = COUNTED_PATHS.has(data.path) ? data.path : /^\/models\/[A-Za-z0-9._-]{1,80}$/.test(String(data.path)) ? '/models' : 'other';
  let referrer = '';
  try {
    const host = new URL(String(data.referrer)).hostname.toLowerCase().replace(/^www\./, '');
    // Moving between our own pages isn't a referral. (`wrangler dev` presents
    // requests as vectorbench.ai, so localhost has to be named separately.)
    const own = [url.hostname.replace(/^www\./, ''), 'localhost', '127.0.0.1'];
    if (!own.includes(host) && /^[a-z0-9.-]{3,80}$/.test(host)) referrer = host;
  } catch {}
  // Each new referrer is a new row, and the referrer is whatever the request
  // says, so past a day's ceiling new ones are counted together as 'other'.
  await env.DB.prepare(
    `INSERT INTO page_views (day, path, referrer, views)
     VALUES (?1, ?2, CASE WHEN ?3 = '' OR EXISTS (SELECT 1 FROM page_views WHERE day = ?1 AND path = ?2 AND referrer = ?3)
                          OR (SELECT COUNT(*) FROM page_views WHERE day = ?1) < ?4
                     THEN ?3 ELSE 'other' END, 1)
     ON CONFLICT (day, path, referrer) DO UPDATE SET views = views + 1`,
  )
    .bind(now().slice(0, 10), path, referrer, PAGE_VIEW_ROWS_PER_DAY)
    .run();
  return new Response(null, { status: 204 });
}

/* Housekeeping ----------------------------------------------------------- */

async function prune(env) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM matchups WHERE created_at < ?`).bind(ago(24 * 60 * 60 * 1000)),
    env.DB.prepare(`DELETE FROM page_views WHERE day < ?`).bind(ago(PAGE_VIEW_DAYS * 24 * 60 * 60 * 1000).slice(0, 10)),
    // Partner applications we said no to; the privacy page quotes the
    // time. A declined applicant never had a key, so has no setups.
    env.DB.prepare(
      `DELETE FROM partners WHERE status = 'declined' AND decided_at < ? AND NOT EXISTS (SELECT 1 FROM partner_setups s WHERE s.partner_id = partners.id)`,
    ).bind(ago(DECLINED_KEPT_MS)),
  ]);
}
