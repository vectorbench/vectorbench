// The arena API end to end: worker/index.js answering real requests against
// a database built from the real migrations (scripts/local-d1.mjs).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { addressKeys } from '../worker/guard.js';
import { SESSION_MS, seal } from '../worker/apply.js';

const SITE = 'https://vectorbench.ai';
const MODELS = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];
const PROMPTS = ['fox', 'clock', 'tower', 'kite'];
const svg = (label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${label}</title><rect width="10" height="10"/></svg>`;

let copies = 0;

// The keys that switch the bot check on.
const CHECK = { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 'secret' };

// What Turnstile says about each token a test hands in. Any other token failed.
const TOKENS = {
  'vote-token': { success: true, action: 'vote', hostname: 'vectorbench.ai' },
  'other-token': { success: true, action: 'other', hostname: 'vectorbench.ai' },
  'elsewhere-token': { success: true, action: 'vote', hostname: 'example.com' },
};

/** Stands in for Turnstile for one test; returns what it was asked. */
function turnstile(t) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    asked.push({ url: String(url), ...Object.fromEntries(init.body) });
    return Response.json(TOKENS[init.body.get('response')] ?? { success: false, 'error-codes': ['invalid-input-response'] });
  });
  return asked;
}

/** An edge rate limiter (wrangler.jsonc) that lets everything through until it is shut. */
function limiter() {
  const self = { open: true, keys: [], limit: async ({ key }) => (self.keys.push(key), { success: self.open }) };
  return self;
}

/**
 * A Worker with its own empty database. The module is loaded afresh each
 * time because it keeps the pool of drawings in memory between requests.
 */
async function arena({ prompts = PROMPTS, models = MODELS, vars = {} } = {}) {
  const { default: worker } = await import(`../worker/index.js?copy=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  const insert = (sql) => DB.sqlite.prepare(sql);
  for (const id of models) insert(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, 'Lab', ?)`).run(id, id.toUpperCase(), at);
  for (const id of prompts) insert(`INSERT INTO prompts (id, text, created_at) VALUES (?, ?, ?)`).run(id, `A ${id}`, at);
  for (const p of prompts) {
    for (const m of models) {
      insert(
        `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES (?, ?, ?, ?, ?, 'live', 'house', ?)`,
      ).run(`${p}-${m}`, p, m, svg(`${p} by ${m}`), `hash-${p}-${m}`, at);
    }
  }

  const sent = [];
  const env = {
    DB,
    ASSETS: { fetch: async () => new Response('a static page') },
    EMAIL: { send: async (message) => sent.push(message) },
    ...vars,
  };

  async function call(path, { method = 'GET', body, cookie, headers = {}, cf } = {}) {
    const background = [];
    const request = new Request(SITE + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json', Origin: SITE } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body),
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    });
    // What Cloudflare knows about the connection; a Node Request has none.
    if (cf) Object.defineProperty(request, 'cf', { value: cf });
    const response = await worker.fetch(request, env, { waitUntil: (job) => background.push(job) });
    await Promise.all(background);
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: response.status, headers: response.headers, text, data };
  }

  /**
   * One browser: keeps the cookies it is given (its voter ID and, once it has
   * cleared the bot check, its pass). `ip` is the address it connects from
   * and `cf` what Cloudflare says about that connection.
   */
  function visitor({ ip, cf } = {}) {
    const jar = new Map();
    const from = { cf, headers: ip ? { 'CF-Connecting-IP': ip } : {} };
    const cookies = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ') || undefined;
    const keep = (response) => {
      for (const set of response.headers.getSetCookie()) {
        const [pair] = set.split(';');
        jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
      }
      return response;
    };
    const self = {
      deal: async () => keep(await call('/api/matchup', { ...from, cookie: cookies() })),
      /** Moves a dealt pair into the past, as if it had been looked at. */
      look(matchupId, ms = 5000) {
        DB.sqlite.prepare(`UPDATE matchups SET created_at = ? WHERE id = ?`).run(new Date(Date.now() - ms).toISOString(), matchupId);
      },
      send: (matchupId, outcome) => call('/api/votes', { ...from, method: 'POST', cookie: cookies(), body: { matchup: matchupId, outcome } }),
      async vote(outcome = 'left') {
        const dealt = await self.deal();
        if (!dealt.data.matchup) return dealt;
        self.look(dealt.data.matchup.id);
        return self.send(dealt.data.matchup.id, outcome);
      },
      /** Trades a bot check token for a pass, if the token is any good. */
      pass: async (token = 'vote-token') => keep(await call('/api/pass', { ...from, method: 'POST', cookie: cookies(), body: { token } })),
      /** The cookies by name, for a test to read or tamper with. */
      jar,
      get cookie() {
        return cookies();
      },
    };
    return self;
  }

  const one = (sql, ...params) => DB.sqlite.prepare(sql).get(...params);

  /** Puts `n` votes straight into the table, as if cast `ago` ms back. They are in no pair's count. */
  let made = 0;
  function past(n, { voter = 'f'.repeat(32), ipHash = 'somewhere-else', ago = 0 } = {}) {
    const at = new Date(Date.now() - ago).toISOString();
    const row = DB.sqlite.prepare(
      `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, counted, created_at)
       VALUES (?, 'old', 'old-left', 'old-right', 'old-left', 'old-right', 'left', ?, ?, 5000, 0, ?)`,
    );
    for (let i = 0; i < n; i++) row.run(`past-${++made}`, voter, ipHash, at);
  }

  /** What stands in the count: every pair's tally added up, and the running total. */
  const tally = () => ({
    pairs: one(`SELECT COALESCE(SUM(wins_a + wins_b + ties), 0) AS n FROM pair_counts`).n,
    total: one(`SELECT value FROM meta WHERE key = 'votes_total'`).value,
  });

  // A browser signed in with Google, as after /api/auth/google/callback:
  // applying to be a partner and sending a partner's drawings need one.
  const secret = vars.SESSION_SECRET || vars.IP_SALT || 'test-session-secret';
  if (!vars.SESSION_SECRET && !vars.IP_SALT) DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('session_secret', ?)`).run(secret);
  const signedIn = async (who = {}) =>
    `vb_session=${await seal(secret, 'session', { p: 'google', s: 'g-ada', e: 'ada@example.com', v: 1, n: 'Ada Lovelace', d: null, ...who }, SESSION_MS)}`;
  const session = await signedIn();

  return { worker, env, DB, call, visitor, one, sent, past, tally, session, signedIn };
}

test('pages are served from the static files, and unknown API paths are a JSON 404', async () => {
  const { call } = await arena();
  assert.equal((await call('/faq')).text, 'a static page');
  const missing = await call('/api/nothing');
  assert.equal(missing.status, 404);
  assert.ok(missing.data.error);
});

test('a POST from another site, or one that isn’t JSON, is refused', async () => {
  const { call } = await arena();
  const foreign = await call('/api/hit', { method: 'POST', body: { path: '/' }, headers: { Origin: 'https://example.com' } });
  assert.equal(foreign.status, 403);
  const form = await call('/api/hit', { method: 'POST', body: 'path=/', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415);
  const garbage = await call('/api/votes', { method: 'POST', body: '{not json' });
  assert.equal(garbage.status, 400);
});

test('a matchup is two models’ drawings of one prompt, with no names, and gives the browser its voter cookie', async () => {
  const { visitor, one } = await arena();
  const browser = visitor();
  const dealt = await browser.deal();
  assert.equal(dealt.status, 200);
  const { matchup } = dealt.data;
  assert.deepEqual(Object.keys(matchup).sort(), ['criteria', 'id', 'left', 'prompt', 'right']);

  const row = one(`SELECT * FROM matchups WHERE id = ?`, matchup.id);
  assert.equal(matchup.left, `/api/entries/${row.left_entry}.svg`);
  const [leftPrompt, leftModel] = row.left_entry.split('-');
  const [rightPrompt, rightModel] = row.right_entry.split('-');
  assert.equal(leftPrompt, rightPrompt);
  assert.notEqual(leftModel, rightModel);

  const cookie = dealt.headers.get('Set-Cookie');
  assert.match(cookie, /^vb_voter=[0-9a-f]{32}; /);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Secure/);
  // The same browser keeps its id.
  assert.equal((await browser.deal()).headers.get('Set-Cookie'), null);
});

test('an arena with no drawings says so', async () => {
  const { visitor } = await arena({ prompts: [] });
  assert.deepEqual((await visitor().deal()).data, { matchup: null, reason: 'empty' });
});

test('a vote is counted once and answers with who drew what', async () => {
  const { visitor, one } = await arena();
  const browser = visitor();
  const { matchup } = (await browser.deal()).data;

  const hasty = await browser.send(matchup.id, 'left');
  assert.equal(hasty.status, 429);
  assert.equal(hasty.data.code, 'too_fast');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);

  browser.look(matchup.id);
  const voted = await browser.send(matchup.id, 'left');
  assert.equal(voted.status, 200);
  const row = one(`SELECT * FROM matchups WHERE id = ?`, matchup.id);
  assert.equal(voted.data.outcome, 'left');
  assert.equal(voted.data.left.model.id, row.left_entry.split('-')[1]);
  assert.equal(voted.data.right.model.id, row.right_entry.split('-')[1]);
  // The standings stay hidden until the leaderboard opens.
  assert.equal(voted.data.left.rating, null);
  // No head-to-head tally on the reveal.
  assert.equal('record' in voted.data, false);
  assert.equal(voted.data.board.open, false);
  assert.equal(voted.data.board.votes, 1);

  const stored = one(`SELECT * FROM votes WHERE matchup_id = ?`, matchup.id);
  assert.equal(stored.outcome, 'left');
  assert.equal(stored.counted, 1);
  assert.ok(stored.think_ms >= 5000);
  const pair = one(`SELECT * FROM pair_counts`);
  assert.equal(pair.wins_a + pair.wins_b, 1);
  assert.equal(stored.left_model === pair.model_a ? pair.wins_a : pair.wins_b, 1);
  assert.equal(one(`SELECT value FROM meta WHERE key = 'votes_total'`).value, '1');

  // Voting again on the same pair changes nothing and repeats the first answer.
  const again = await browser.send(matchup.id, 'right');
  assert.equal(again.status, 200);
  assert.equal(again.data.outcome, 'left');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 1);
  assert.equal(one(`SELECT wins_a + wins_b + ties AS n FROM pair_counts`).n, 1);
  assert.equal(one(`SELECT value FROM meta WHERE key = 'votes_total'`).value, '1');
});

test('a tie counts for neither model', async () => {
  const { visitor, one } = await arena();
  assert.equal((await visitor().vote('both_bad')).status, 200);
  assert.deepEqual({ ...one(`SELECT wins_a, wins_b, ties FROM pair_counts`) }, { wins_a: 0, wins_b: 0, ties: 1 });
});

test('a vote is only taken for a pair we dealt, from the browser we dealt it to', async () => {
  const { visitor, one } = await arena();
  const browser = visitor();
  const { matchup } = (await browser.deal()).data;
  browser.look(matchup.id);

  const stranger = visitor();
  await stranger.deal();
  assert.equal((await stranger.send(matchup.id, 'left')).status, 403);
  assert.equal((await stranger.send('made-up-id', 'left')).status, 410);
  assert.equal((await browser.send(matchup.id, 'the left one')).status, 400);

  browser.look(matchup.id, 7 * 60 * 60 * 1000);
  const stale = await browser.send(matchup.id, 'left');
  assert.equal(stale.status, 410);
  assert.equal(stale.data.code, 'expired');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);
});

test('nobody is shown a pair twice, and the pairs run out', async () => {
  const { visitor, one } = await arena({ prompts: ['fox'], models: ['alpha', 'bravo', 'charlie'] });
  const browser = visitor();
  for (let i = 0; i < 3; i++) assert.equal((await browser.vote()).status, 200);
  assert.equal(one(`SELECT COUNT(DISTINCT left_entry || '/' || right_entry) AS n FROM votes`).n, 3);
  assert.deepEqual((await browser.deal()).data, { matchup: null, reason: 'finished' });
  // Someone else, somewhere else, still has all three.
  assert.ok((await visitor({ ip: '198.51.100.9' }).deal()).data.matchup);
});

/**
 * Deals `n` pairs to fresh browsers spread over a few addresses and says
 * what share of them each model was in.
 */
async function dealtShares({ DB, visitor }, n) {
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const { data } = await visitor({ ip: `203.0.113.${i % 20}` }).deal();
    const row = DB.sqlite.prepare(`SELECT left_entry, right_entry FROM matchups WHERE id = ?`).get(data.matchup.id);
    for (const entry of [row.left_entry, row.right_entry]) counts.set(entry.split('-')[1], (counts.get(entry.split('-')[1]) ?? 0) + 1);
  }
  return (model) => (counts.get(model) ?? 0) / n;
}

test('the models behind on the votes that count are dealt more; votes from before the round don’t count', async () => {
  const mean = (inDeals, models) => models.reduce((sum, m) => sum + inDeals(m), 0) / models.length;
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const setUp = async (meta, votes) => {
    const a = await arena();
    let made = 0;
    const cast = a.DB.sqlite.prepare(
      `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, counted, created_at)
       VALUES (?, 'fox', ?, ?, ?, ?, 'left', ?, 'somewhere-else', 5000, 1, ?)`,
    );
    for (const [x, y, n, minutes] of votes) for (let i = 0; i < n; i++) cast.run(`set-${++made}`, `fox-${x}`, `fox-${y}`, x, y, 'f'.repeat(32), at(minutes));
    for (const [key, minutes] of Object.entries(meta)) a.DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`).run(key, at(minutes));
    return a;
  };

  // Charlie and delta met 2,000 times before this round, alpha and bravo 400
  // times in it: charlie, delta and echo are the ones behind.
  const round = await dealtShares(await setUp({ round_from: 600 }, [['charlie', 'delta', 2000, 900], ['alpha', 'bravo', 400, 60]]), 400);
  assert.ok(mean(round, ['charlie', 'delta', 'echo']) > 1.5 * mean(round, ['alpha', 'bravo']), ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map(round).join());

  // While a new round waits for its votes, the votes since it went live are
  // the ones that count: alpha and bravo met before it, charlie and delta since.
  const pending = await dealtShares(await setUp({ round_pending: 120 }, [['alpha', 'bravo', 400, 600], ['charlie', 'delta', 400, 60]]), 400);
  assert.ok(mean(pending, ['alpha', 'bravo', 'echo']) > 1.5 * mean(pending, ['charlie', 'delta']), ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map(pending).join());
});

test('clearing cookies does not get an address a second go at the pairs it judged today', async () => {
  const { visitor, DB } = await arena({ prompts: ['fox'], models: ['alpha', 'bravo', 'charlie'] });
  const home = '203.0.113.20';
  const first = visitor({ ip: home });
  for (let i = 0; i < 2; i++) assert.equal((await first.vote()).status, 200);

  // A fresh cookie at the same address gets only the pair nobody there has judged.
  const again = visitor({ ip: home });
  assert.equal((await again.vote()).status, 200);
  assert.deepEqual((await again.deal()).data, { matchup: null, reason: 'finished' });
  assert.deepEqual((await visitor({ ip: home }).deal()).data, { matchup: null, reason: 'finished' });
  // Another address is not affected.
  assert.ok((await visitor({ ip: '203.0.113.21' }).deal()).data.matchup);

  // A day later the address may judge them again; the first browser still may not.
  DB.sqlite.prepare(`UPDATE votes SET created_at = ?`).run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
  assert.ok((await visitor({ ip: home }).deal()).data.matchup);
  assert.equal((await first.deal()).data.matchup.left.includes('fox'), true); // the one pair `first` never judged
});

test('a second vote on a pair from one address is answered as usual but not counted', async () => {
  const { visitor, one, tally } = await arena({ prompts: ['fox'], models: ['alpha', 'bravo'] });
  const home = '203.0.113.30';
  // Two cookies, both dealt the only pair before either has voted.
  const one_ = visitor({ ip: home });
  const two = visitor({ ip: home });
  const dealtOne = (await one_.deal()).data.matchup;
  const dealtTwo = (await two.deal()).data.matchup;
  one_.look(dealtOne.id);
  two.look(dealtTwo.id);

  assert.equal((await one_.send(dealtOne.id, 'left')).status, 200);
  const counted = tally();
  const second = await two.send(dealtTwo.id, 'right');
  assert.equal(second.status, 200);
  assert.ok(second.data.left.model.id);
  assert.deepEqual(tally(), counted);
  const stored = one(`SELECT counted, void_note, voided_at FROM votes WHERE matchup_id = ?`, dealtTwo.id);
  assert.equal(stored.counted, 0);
  assert.equal(stored.void_note, 'address already judged this pair');
  assert.ok(stored.voided_at);

  // The same pair from another address counts.
  assert.equal((await visitor({ ip: '203.0.113.31' }).vote()).status, 200);
  assert.equal(tally().pairs, counted.pairs + 1);
});

test('a vote cast within a second and a half of the deal is turned away', async () => {
  const { visitor, one } = await arena();
  const browser = visitor();
  const { matchup } = (await browser.deal()).data;
  browser.look(matchup.id, 1400);
  const hasty = await browser.send(matchup.id, 'left');
  assert.equal(hasty.status, 429);
  assert.equal(hasty.data.code, 'too_fast');
  browser.look(matchup.id, 1600);
  assert.equal((await browser.send(matchup.id, 'left')).status, 200);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 1);
});

test('with the IP_SALT secret set, the salt is not kept in the database', async () => {
  const { visitor, one } = await arena({ vars: { IP_SALT: 'a-secret-salt' } });
  assert.equal((await visitor({ ip: '203.0.113.40' }).vote()).status, 200);
  assert.equal(one(`SELECT COUNT(*) AS n FROM meta WHERE key = 'ip_salt'`).n, 0);
  assert.match(one(`SELECT ip_hash FROM votes`).ip_hash, /^[0-9a-f]{32}$/);
});

test('one address can cast 30 votes a minute and no more', async () => {
  const { visitor, one } = await arena();
  const browser = visitor();
  for (let i = 0; i < 30; i++) assert.equal((await browser.vote()).status, 200, `vote ${i + 1}`);
  const over = await browser.vote();
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'slow_down');
  // A fresh cookie from the same address doesn't get around it.
  assert.equal((await visitor().vote()).status, 429);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 30);
});

test('the leaderboard stays closed until there are enough votes, then lists the models', async () => {
  const closed = await arena();
  await closed.visitor().vote();
  const locked = await closed.call('/api/leaderboard');
  assert.equal(locked.status, 200);
  assert.equal(locked.data.locked, true);
  assert.equal(locked.data.votes, 1);
  assert.equal(locked.data.goal, 1000);
  assert.equal(locked.data.perModel, 100);
  // Counts only: no names, ratings or order while it's closed.
  assert.deepEqual(Object.keys(locked.data).sort(), ['fewest', 'goal', 'locked', 'models', 'perModel', 'votes']);

  const open = await arena({ vars: { LEADERBOARD_OPEN: '1' } });
  const browser = open.visitor();
  for (let i = 0; i < 12; i++) await browser.vote(i % 3 ? 'left' : 'right');
  // Refits are throttled to one every few seconds; the cron's is not.
  const jobs = [];
  await open.worker.scheduled({}, open.env, { waitUntil: (job) => jobs.push(job) });
  await Promise.all(jobs);
  const board = await open.call('/api/leaderboard');
  assert.equal(board.status, 200);
  assert.equal(board.data.votes, 12);
  assert.ok(board.data.models.length >= 2);
  assert.equal(board.data.models.reduce((sum, m) => sum + m.votes, 0), 24); // each vote is one game for two models
  for (const model of board.data.models) {
    assert.ok(model.low <= model.rating && model.rating <= model.high);
    assert.equal(model.wins + model.losses + model.ties, model.votes);
  }
});

test('one pool: a partner’s drawing meets ours, and its votes count toward the one ranking', async () => {
  const { call, visitor, DB, worker, env } = await arena({ prompts: ['fox'], models: ['alpha', 'beta'], vars: { LEADERBOARD_OPEN: '1' } });
  const at = new Date().toISOString();
  DB.sqlite
    .prepare(
      `INSERT INTO partners (id, provider, subject, credit_platform, credit_handle, setup, status, created_at, updated_at)
       VALUES ('partner', 'google', 'sub', 'x', 'someone', 'how', 'approved', ?, ?)`,
    )
    .run(at, at);
  // A second live drawing of the same prompt by alpha, sent by the partner.
  DB.sqlite
    .prepare(
      `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, credit_platform, credit_handle, partner_id, created_at)
       VALUES ('fox-alpha-partner', 'fox', 'alpha', ?, 'hash-partner', 'live', 'community', 'x', 'someone', 'partner', ?)`,
    )
    .run(svg('fox by alpha, in an agent'), at);

  // Two pairs of drawings, one pairing of models: both are dealt to one browser, then it is done.
  const browser = visitor();
  const shown = new Set();
  for (let i = 0; i < 2; i++) {
    const dealt = await browser.deal();
    const { left, right, id } = dealt.data.matchup;
    for (const side of [left, right]) shown.add(side);
    browser.look(id);
    const answer = await browser.send(id, 'left');
    assert.equal(answer.status, 200);
    // The reveal names the model and credits the partner; it says nothing of a track or an agent.
    assert.deepEqual(Object.keys(answer.data).sort(), ['board', 'criteria', 'left', 'outcome', 'right']);
    for (const side of [answer.data.left, answer.data.right]) assert.ok(!('harness' in side) && !('track' in side));
    assert.deepEqual([answer.data.left.model.id, answer.data.right.model.id].sort(), ['alpha', 'beta']);
  }
  assert.deepEqual([...shown].sort(), ['/api/entries/fox-alpha-partner.svg', '/api/entries/fox-alpha.svg', '/api/entries/fox-beta.svg']);
  assert.equal((await browser.deal()).data.reason, 'finished');

  // Both votes are in the one set of totals and the one leaderboard.
  const one = (sql) => DB.sqlite.prepare(sql).get();
  assert.equal(one(`SELECT value FROM meta WHERE key = 'votes_total'`).value, '2');
  assert.equal(one(`SELECT SUM(wins_a + wins_b + ties) AS n FROM pair_counts`).n, 2);
  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
  await Promise.all(jobs);
  const board = await call('/api/leaderboard');
  assert.equal(board.data.votes, 2);
  assert.ok(!('track' in board.data));
  assert.deepEqual(board.data.models.map((m) => m.votes), [2, 2]);
  for (const model of board.data.models) assert.ok(!('harnesses' in model));
  // There is no second ranking to ask for: the parameter is ignored.
  assert.deepEqual((await call('/api/leaderboard?track=preferred')).data.models.map((m) => m.id).sort(), ['alpha', 'beta']);
});

test('a drawing is served as an inert image, and only once it is live', async () => {
  const { call, DB } = await arena();
  const live = await call('/api/entries/fox-alpha.svg');
  assert.equal(live.status, 200);
  assert.match(live.headers.get('Content-Type'), /^image\/svg\+xml/);
  assert.match(live.headers.get('Content-Security-Policy'), /default-src 'none'.*sandbox/);
  assert.equal(live.headers.get('X-Content-Type-Options'), 'nosniff');

  DB.sqlite.prepare(`UPDATE entries SET status = 'pending' WHERE id = 'fox-alpha'`).run();
  assert.equal((await call('/api/entries/fox-alpha.svg')).status, 404);
});

test('page views are counted by page and referring site, with nothing about the visitor', async () => {
  const { call, DB } = await arena();
  const hit = (body) => call('/api/hit', { method: 'POST', body });
  assert.equal((await hit({ path: '/arena', referrer: 'https://www.news.example/item?id=1' })).status, 204);
  await hit({ path: '/arena', referrer: 'https://news.example/' });
  await hit({ path: '/arena', referrer: 'https://vectorbench.ai/' });
  await hit({ path: '/wp-admin', referrer: '' });
  const rows = DB.sqlite.prepare(`SELECT path, referrer, views FROM page_views ORDER BY path, referrer`).all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { path: '/arena', referrer: '', views: 1 },
    { path: '/arena', referrer: 'news.example', views: 2 },
    { path: 'other', referrer: '', views: 1 },
  ]);
});

test('VOTING_PAUSED stops dealing and voting and leaves the rest up', async () => {
  const { visitor, call, env, one } = await arena();
  const browser = visitor();
  const { matchup } = (await browser.deal()).data;
  browser.look(matchup.id);

  env.VOTING_PAUSED = '1';
  assert.deepEqual((await browser.deal()).data, { matchup: null, reason: 'paused' });
  const refused = await browser.send(matchup.id, 'left');
  assert.equal(refused.status, 503);
  assert.equal(refused.data.code, 'paused');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);
  const standings = await call('/api/leaderboard');
  assert.equal(standings.status, 200);
  assert.equal(standings.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await call('/api/entries/fox-alpha.svg')).status, 200);

  delete env.VOTING_PAUSED;
  assert.equal((await browser.send(matchup.id, 'left')).status, 200);
});

test('the cron refits the ratings and clears out day-old matchups', async () => {
  const { worker, env, visitor, one, DB } = await arena();
  const browser = visitor();
  await browser.vote();
  const { matchup } = (await browser.deal()).data;
  DB.sqlite.prepare(`UPDATE matchups SET created_at = ? WHERE id != ?`).run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), matchup.id);

  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
  await Promise.all(jobs);

  assert.equal(one(`SELECT COUNT(*) AS n FROM matchups`).n, 1);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 1); // votes are kept
  assert.equal(one(`SELECT COUNT(*) AS n FROM ratings`).n, MODELS.length);
  assert.equal(one(`SELECT value FROM meta WHERE key = 'ratings_votes'`).value, '1');
});

test('the staging copy tells search engines to stay away; the live site does not', async () => {
  const live = await arena();
  assert.equal((await live.call('/faq')).headers.get('X-Robots-Tag'), null);
  assert.equal((await live.call('/api/sources')).headers.get('X-Robots-Tag'), null);

  const staging = await arena({ vars: { STAGING: '1' } });
  assert.equal((await staging.call('/faq')).headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.equal((await staging.call('/api/sources')).headers.get('X-Robots-Tag'), 'noindex, nofollow');
  assert.match((await staging.call('/robots.txt')).text, /Disallow: \/\n/);
  const dealt = await staging.visitor().deal();
  assert.ok(dealt.data.matchup);
  assert.match(dealt.headers.get('Set-Cookie'), /^vb_voter=/);
});

/* Vote integrity ----------------------------------------------------------- */

test('with the bot check on, a browser has to clear it once before its votes are taken', async (t) => {
  const { visitor, one, tally } = await arena({ vars: CHECK });
  const asked = turnstile(t);
  const browser = visitor({ ip: '192.0.2.7' });

  // The first pair says a check is due, and which one.
  const dealt = await browser.deal();
  assert.equal(dealt.status, 200);
  assert.equal(dealt.data.check, 'site');
  const { matchup } = dealt.data;
  browser.look(matchup.id);

  const early = await browser.send(matchup.id, 'left');
  assert.equal(early.status, 403);
  assert.equal(early.data.code, 'check');
  assert.equal(early.data.check, 'site');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);
  assert.deepEqual(tally(), { pairs: 0, total: '0' });
  assert.equal(asked.length, 0);

  // A token that failed, was earned for something else, or somewhere else, buys nothing.
  for (const token of ['failed-token', 'other-token', 'elsewhere-token']) {
    const refused = await browser.pass(token);
    assert.equal(refused.status, 403, token);
    assert.equal(refused.data.code, 'turnstile', token);
    assert.deepEqual(refused.headers.getSetCookie(), [], token);
  }
  assert.equal(asked.length, 3);
  // Nor does no token at all, which Turnstile isn't even asked about.
  for (const token of [null, '', 42, 'x'.repeat(2049)]) assert.equal((await browser.pass(token)).status, 403, String(token).slice(0, 20));
  assert.equal(asked.length, 3);
  assert.equal(browser.jar.has('vb_pass'), false);
  assert.equal((await browser.send(matchup.id, 'left')).status, 403);

  const passed = await browser.pass('vote-token');
  assert.equal(passed.status, 204);
  assert.equal(passed.text, '');
  assert.deepEqual(asked.at(-1), {
    url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    secret: 'secret',
    response: 'vote-token',
    remoteip: '192.0.2.7',
  });
  const cookie = passed.headers.get('Set-Cookie');
  assert.match(cookie, /^vb_pass=[0-9a-z]{1,12}\.[0-9a-f]{64}; /);
  assert.match(cookie, /; Path=\/(;|$)/);
  assert.match(cookie, /; Max-Age=86400(;|$)/);
  assert.match(cookie, /; HttpOnly(;|$)/);
  assert.match(cookie, /; Secure(;|$)/);
  assert.match(cookie, /; SameSite=Lax(;|$)/);
  assert.equal(passed.headers.get('Cache-Control'), 'no-store');

  // The same vote is now taken, and nothing more is asked of this browser.
  const voted = await browser.send(matchup.id, 'left');
  assert.equal(voted.status, 200);
  assert.equal(voted.data.outcome, 'left');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE counted = 1`).n, 1);
  assert.deepEqual(tally(), { pairs: 1, total: '1' });
  const next = await browser.deal();
  assert.ok(next.data.matchup);
  assert.equal('check' in next.data, false);
  assert.equal((await browser.vote('right')).status, 200);
  assert.equal(asked.length, 4);

  // A browser that hasn't cleared it is still asked to.
  assert.equal((await visitor({ ip: '192.0.2.7' }).deal()).data.check, 'site');
});

test('a pass is only good in the browser that earned it', async (t) => {
  const { visitor, one } = await arena({ vars: CHECK });
  turnstile(t);
  const owner = visitor();
  await owner.deal();
  assert.equal((await owner.pass()).status, 204);

  const thief = visitor();
  const { matchup } = (await thief.deal()).data;
  thief.look(matchup.id);
  thief.jar.set('vb_pass', owner.jar.get('vb_pass'));
  const stolen = await thief.send(matchup.id, 'left');
  assert.equal(stolen.status, 403);
  assert.equal(stolen.data.code, 'check');
  assert.equal((await thief.deal()).data.check, 'site');

  // Nor is a pass that was made up, or cut short.
  for (const forged of ['', 'pass', `${Date.now().toString(36)}.${'0'.repeat(64)}`, owner.jar.get('vb_pass').slice(0, -1)]) {
    thief.jar.set('vb_pass', forged);
    assert.equal((await thief.send(matchup.id, 'left')).data.code, 'check', forged);
  }
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);

  // It still works where it came from.
  assert.equal((await owner.vote()).status, 200);
});

test('a pass is only handed to a browser that has been dealt a pair', async (t) => {
  const { call, visitor } = await arena({ vars: CHECK });
  const asked = turnstile(t);
  const cold = await call('/api/pass', { method: 'POST', body: { token: 'vote-token' } });
  assert.equal(cold.status, 400);
  assert.equal(cold.data.code, 'expired');
  assert.equal(cold.headers.get('Set-Cookie'), null);
  // A voter ID has to be one of ours in shape, too.
  const odd = await call('/api/pass', { method: 'POST', cookie: 'vb_voter=me', body: { token: 'vote-token' } });
  assert.equal(odd.status, 400);
  assert.equal(asked.length, 0);

  const browser = visitor();
  await browser.deal();
  assert.equal((await call('/api/pass', { method: 'POST', cookie: browser.cookie, body: 'not json' })).status, 400);
  assert.equal((await call('/api/pass', { cookie: browser.cookie })).status, 404);
});

test('with the bot check off, votes need no pass and none is handed out', async (t) => {
  const { call, visitor, one } = await arena();
  const asked = turnstile(t);
  const browser = visitor();
  const dealt = await browser.deal();
  assert.deepEqual(Object.keys(dealt.data), ['matchup']);
  browser.look(dealt.data.matchup.id);
  assert.equal((await browser.send(dealt.data.matchup.id, 'left')).status, 200);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE counted = 1`).n, 1);

  // The page may still ask; it is told all is well and given nothing.
  for (const answer of [await browser.pass('vote-token'), await call('/api/pass', { method: 'POST', body: {} })]) {
    assert.equal(answer.status, 204);
    assert.equal(answer.headers.get('Set-Cookie'), null);
  }
  assert.equal(asked.length, 0);

  // Half the keys is not a check: it stays off.
  for (const vars of [{ TURNSTILE_SITE_KEY: 'site' }, { TURNSTILE_SECRET: 'secret' }]) {
    const half = await arena({ vars });
    const other = half.visitor();
    assert.equal('check' in (await other.deal()).data, false);
    assert.equal((await other.vote()).status, 200);
  }
});

test('with the bot check on, each browser is held to 30 votes a minute, not each address', async (t) => {
  const { visitor, one } = await arena({ vars: CHECK });
  turnstile(t);
  const eager = visitor({ ip: '192.0.2.7' });
  await eager.deal();
  await eager.pass();
  for (let i = 0; i < 30; i++) assert.equal((await eager.vote()).status, 200, `vote ${i + 1}`);
  const over = await eager.vote();
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'slow_down');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 30);

  // Someone else at the same address is not held back by it.
  const colleague = visitor({ ip: '192.0.2.7' });
  await colleague.deal();
  await colleague.pass();
  assert.equal((await colleague.vote()).status, 200);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 31);
  assert.equal(one(`SELECT COUNT(DISTINCT ip_hash) AS n FROM votes`).n, 1);
  assert.equal((await eager.vote()).status, 429);
});

test('with the bot check on, one address is held to 120 votes a minute between all its browsers', async (t) => {
  const { visitor, one, past } = await arena({ vars: CHECK });
  turnstile(t);
  const voter = async (ip) => {
    const browser = visitor({ ip });
    await browser.deal();
    await browser.pass();
    return browser;
  };
  assert.equal((await (await voter('192.0.2.7')).vote()).status, 200);
  const { ip_hash: ipHash } = one(`SELECT ip_hash FROM votes`);

  // 118 more from other browsers there: 119 in the minute, so one more fits.
  past(118, { ipHash, ago: 10_000 });
  assert.equal((await (await voter('192.0.2.7')).vote()).status, 200);
  const over = await (await voter('192.0.2.7')).vote();
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'slow_down');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE ip_hash = ?`, ipHash).n, 120);
  // The address next door is someone else.
  assert.equal((await (await voter('192.0.2.8')).vote()).status, 200);
});

test('one browser can cast 300 votes a day and one address 1,500', async () => {
  const { visitor, one, past } = await arena();
  const HOURS = 60 * 60 * 1000;
  const regular = visitor({ ip: '192.0.2.7' });
  assert.equal((await regular.vote()).status, 200);
  const { voter_id: voter, ip_hash: ipHash } = one(`SELECT voter_id, ip_hash FROM votes`);
  assert.equal(regular.cookie, `vb_voter=${voter}`);

  // Votes from more than a day ago don't count against today.
  past(400, { voter, ago: 25 * HOURS });
  past(298, { voter, ago: 3 * HOURS });
  assert.equal((await regular.vote()).status, 200); // the 300th
  const over = await regular.vote();
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'slow_down');
  assert.match(over.data.error, /day/);
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE voter_id = ? AND created_at > ?`, voter, new Date(Date.now() - 24 * HOURS).toISOString()).n, 300);

  // Another browser at the same address has its own day, until the address has had its 1,500.
  const other = visitor({ ip: '192.0.2.7' });
  assert.equal((await other.vote()).status, 200);
  past(1496, { ipHash, ago: 3 * HOURS }); // with the three above: 1,499
  assert.equal((await other.vote()).status, 200); // the address's 1,500th
  const full = await other.vote();
  assert.equal(full.status, 429);
  assert.match(full.data.error, /day/);
  assert.equal((await visitor({ ip: '192.0.2.8' }).vote()).status, 200);
});

test('a blocked voter, address or network is answered as usual but its votes are not counted', async () => {
  // Who is blocked, a browser the block must catch, and one it must not.
  const cases = [
    { kind: 'voter', column: 'voter_id', caught: null, spared: '198.51.100.7' },
    { kind: 'address', column: 'ip_hash', caught: '198.51.100.7', spared: '198.51.100.8' },
    { kind: 'network', column: 'net_hash', caught: '198.51.100.200', spared: '198.51.101.7' },
  ];
  for (const { kind, column, caught, spared } of cases) {
    const { visitor, one, DB, tally } = await arena();
    const first = visitor({ ip: '198.51.100.7' });
    assert.equal((await first.vote()).status, 200, kind);
    const counted = one(`SELECT * FROM votes`);
    assert.equal(counted.counted, 1, kind);
    assert.equal(counted.void_note, null, kind);
    assert.equal(counted.voided_at, null, kind);
    assert.deepEqual(tally(), { pairs: 1, total: '1' }, kind);

    DB.sqlite.prepare(`INSERT INTO blocks (key, kind, note, votes, created_at) VALUES (?, ?, 'test', 1, ?)`).run(counted[column], kind, new Date().toISOString());

    // The same browser for a voter block; a new browser there for the others.
    const blocked = caught ? visitor({ ip: caught }) : first;
    const { matchup } = (await blocked.deal()).data;
    blocked.look(matchup.id);
    const answer = await blocked.send(matchup.id, 'right');
    assert.equal(answer.status, 200, kind);
    assert.equal(answer.data.outcome, 'right', kind);
    assert.ok(answer.data.left.model.id && answer.data.right.model.id, kind);
    assert.deepEqual(Object.keys(answer.data).sort(), ['board', 'criteria', 'left', 'outcome', 'right'], kind);
    assert.equal(answer.data.board.votes, 1, kind);

    const stored = one(`SELECT * FROM votes WHERE matchup_id = ?`, matchup.id);
    assert.equal(stored.outcome, 'right', kind);
    assert.equal(stored.counted, 0, kind);
    assert.equal(stored.void_note, 'blocked', kind);
    assert.equal(stored.voided_at, stored.created_at, kind);
    assert.deepEqual(tally(), { pairs: 1, total: '1' }, kind);
    // Asked again, it gets the same answer and still nothing moves.
    assert.equal((await blocked.send(matchup.id, 'left')).data.outcome, 'right', kind);
    assert.equal((await blocked.vote()).status, 200, kind);
    assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE counted = 0 AND void_note = 'blocked'`).n, 2, kind);
    assert.deepEqual(tally(), { pairs: 1, total: '1' }, kind);

    // Everyone else still counts.
    const bystander = visitor({ ip: spared });
    assert.equal((await bystander.vote()).status, 200, kind);
    assert.equal(one(`SELECT COUNT(*) AS n FROM votes WHERE counted = 1`).n, 2, kind);
    assert.deepEqual(tally(), { pairs: 2, total: '2' }, kind);
  }
});

test('a vote is kept with hashes of its address and network and the network operator’s number, never the address', async () => {
  const { visitor, one, DB } = await arena();
  const ip = '203.0.113.45';
  assert.equal((await visitor({ ip, cf: { asn: 13335 } }).vote()).status, 200);
  const stored = one(`SELECT * FROM votes`);
  assert.match(stored.ip_hash, /^[0-9a-f]{32}$/);
  assert.match(stored.net_hash, /^[0-9a-f]{32}$/);
  assert.notEqual(stored.net_hash, stored.ip_hash);
  assert.equal(stored.asn, 13335);
  for (const table of ['votes', 'matchups']) {
    for (const row of DB.sqlite.prepare(`SELECT * FROM ${table}`).all()) assert.equal(JSON.stringify(row).includes('203.0.113'), false, table);
  }

  // The same address again: the same hashes. A neighbor: the same network only.
  const hashes = async (browser) => {
    const { matchup } = (await browser.deal()).data;
    browser.look(matchup.id);
    assert.equal((await browser.send(matchup.id, 'left')).status, 200);
    return { ...one(`SELECT ip_hash, net_hash, asn FROM votes WHERE matchup_id = ?`, matchup.id) };
  };
  assert.deepEqual(await hashes(visitor({ ip })), { ip_hash: stored.ip_hash, net_hash: stored.net_hash, asn: null });
  const neighbor = await hashes(visitor({ ip: '203.0.113.46', cf: { asn: '13335' } }));
  assert.notEqual(neighbor.ip_hash, stored.ip_hash);
  assert.equal(neighbor.net_hash, stored.net_hash);
  assert.equal(neighbor.asn, 13335);
  const stranger = await hashes(visitor({ ip: '203.0.114.45', cf: {} }));
  assert.notEqual(stranger.net_hash, stored.net_hash);
  assert.equal(stranger.asn, null);
  // An operator number that isn't one is left out.
  for (const asn of ['a network', 0, -1, 1.5, null]) {
    assert.equal((await hashes(visitor({ ip: '203.0.114.45', cf: { asn } }))).asn, null, String(asn));
  }
});

test('every address in one IPv6 /64 is one address, and its /48 is its network', async () => {
  const { visitor, one } = await arena();
  const hashes = async (ip) => {
    const browser = visitor({ ip });
    const { matchup } = (await browser.deal()).data;
    browser.look(matchup.id);
    assert.equal((await browser.send(matchup.id, 'left')).status, 200);
    const dealt = one(`SELECT ip_hash FROM matchups WHERE id = ?`, matchup.id);
    const vote = { ...one(`SELECT ip_hash, net_hash FROM votes WHERE matchup_id = ?`, matchup.id) };
    assert.equal(dealt.ip_hash, vote.ip_hash);
    return vote;
  };
  const home = await hashes('2001:db8:1:2::1');
  assert.deepEqual(await hashes('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), home);
  assert.deepEqual(await hashes('2001:0DB8:0001:0002:0000:0000:0000:0099'), home);

  const street = await hashes('2001:db8:1:3::1');
  assert.notEqual(street.ip_hash, home.ip_hash);
  assert.equal(street.net_hash, home.net_hash);

  const town = await hashes('2001:db8:2:2::1');
  assert.notEqual(town.ip_hash, home.ip_hash);
  assert.notEqual(town.net_hash, home.net_hash);
});

test('switching addresses inside one IPv6 /64 does not get around the address limit', async () => {
  const { visitor, one } = await arena();
  for (let i = 0; i < 30; i++) assert.equal((await visitor({ ip: `2001:db8:1:2::${(i + 1).toString(16)}` }).vote()).status, 200, `vote ${i + 1}`);
  const over = await visitor({ ip: '2001:db8:1:2:ffff::1' }).vote();
  assert.equal(over.status, 429);
  assert.equal(over.data.code, 'slow_down');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 30);
  assert.equal((await visitor({ ip: '2001:db8:1:3::1' }).vote()).status, 200);
});

test('a flood from one address is turned away at the edge before it reaches the database', async () => {
  const API_LIMIT = limiter();
  const { call, visitor, one } = await arena({ vars: { API_LIMIT } });
  const ip = '2001:db8:1:2:aaaa:bbbb:cccc:dddd';
  const key = addressKeys(ip).address;
  assert.equal(key, '2001:db8:1:2::/64');
  const browser = visitor({ ip });

  API_LIMIT.open = false;
  const refused = await browser.deal();
  assert.equal(refused.status, 429);
  assert.equal(refused.data.code, 'slow_down');
  assert.equal(refused.headers.get('Set-Cookie'), null);
  assert.deepEqual(API_LIMIT.keys, [key]);
  assert.equal(one(`SELECT COUNT(*) AS n FROM matchups`).n, 0);
  assert.equal(one(`SELECT COUNT(*) AS n FROM meta WHERE key = 'ip_salt'`).n, 0);

  // Under the limit the same request goes through, and is counted against the same key.
  API_LIMIT.open = true;
  const { matchup } = (await browser.deal()).data;
  browser.look(matchup.id);
  assert.deepEqual(API_LIMIT.keys, [key, key]);

  API_LIMIT.open = false;
  const vote = await browser.send(matchup.id, 'left');
  assert.equal(vote.status, 429);
  assert.equal(vote.data.code, 'slow_down');
  assert.equal(one(`SELECT COUNT(*) AS n FROM votes`).n, 0);
  assert.equal(one(`SELECT COUNT(*) AS n FROM matchups`).n, 1);
  assert.deepEqual(API_LIMIT.keys, [key, key, key]);
  // Everything that writes is behind it.
  const hit = await call('/api/hit', { method: 'POST', body: { path: '/' }, headers: { 'CF-Connecting-IP': ip } });
  assert.equal(hit.status, 429);
  assert.equal(one(`SELECT COUNT(*) AS n FROM page_views`).n, 0);
  // A request with no address is still counted, as one visitor.
  assert.equal((await call('/api/matchup')).status, 429);
  assert.equal(API_LIMIT.keys.at(-1), 'local');

  // Reading the standings or a drawing is not limited: the limiter isn't even asked.
  const asked = API_LIMIT.keys.length;
  assert.equal((await call('/api/leaderboard', { headers: { 'CF-Connecting-IP': ip } })).status, 200);
  assert.equal((await call('/api/entries/fox-alpha.svg', { headers: { 'CF-Connecting-IP': ip } })).status, 200);
  assert.equal((await call('/api/sources', { headers: { 'CF-Connecting-IP': ip } })).status, 200);
  assert.equal((await call('/faq', { headers: { 'CF-Connecting-IP': ip } })).text, 'a static page');
  assert.equal(API_LIMIT.keys.length, asked);

  API_LIMIT.open = true;
  assert.equal((await browser.send(matchup.id, 'left')).status, 200);
});

test('the requests that call another service or invite guessing have a tighter limit of their own', async (t) => {
  const CHECK_LIMIT = limiter();
  const { call, visitor, one, session } = await arena({ vars: { ...CHECK, CHECK_LIMIT } });
  const asked = turnstile(t);
  const ip = '192.0.2.7';
  const from = { headers: { 'CF-Connecting-IP': ip } };
  const browser = visitor({ ip });
  await browser.deal();
  assert.equal((await browser.pass()).status, 204);
  assert.deepEqual(CHECK_LIMIT.keys, [ip]);
  const fetched = asked.length;

  CHECK_LIMIT.open = false;
  const limited = {
    'POST /api/pass': await browser.pass(),
    'POST /api/partners/apply': await call('/api/partners/apply', { ...from, method: 'POST', cookie: session, body: { creditPlatform: 'x', creditHandle: 'ada_draws' } }),
    'GET /api/post': await call(`/api/post?url=${encodeURIComponent('https://x.com/someone/status/1234567890')}`, from),
  };
  for (const [what, answer] of Object.entries(limited)) {
    assert.equal(answer.status, 429, what);
    assert.equal(answer.data.code, 'slow_down', what);
  }
  assert.deepEqual(CHECK_LIMIT.keys, Array(4).fill(ip));
  // Turned away before Turnstile or X was asked anything, or anything was stored.
  assert.equal(asked.length, fetched);
  assert.equal(one(`SELECT COUNT(*) AS n FROM partners`).n, 0);

  // Voting, being dealt pairs and sending a partner's drawing are not under this limit.
  const before = CHECK_LIMIT.keys.length;
  assert.equal((await browser.vote()).status, 200);
  assert.equal((await call('/api/partners/drawings', { ...from, method: 'POST', body: { model: 'alpha', prompt: 'fox', svg: svg('drawing') } })).status, 401);
  assert.equal((await call('/api/hit', { ...from, method: 'POST', body: { path: '/' } })).status, 204);
  assert.equal((await call('/api/leaderboard', from)).status, 200);
  assert.equal(CHECK_LIMIT.keys.length, before);
});

test('a request has to be under both edge limits where both apply', async (t) => {
  const API_LIMIT = limiter();
  const CHECK_LIMIT = limiter();
  const { visitor } = await arena({ vars: { ...CHECK, API_LIMIT, CHECK_LIMIT } });
  turnstile(t);
  const browser = visitor({ ip: '192.0.2.7' });
  await browser.deal();
  assert.equal((await browser.pass()).status, 204);

  API_LIMIT.open = false;
  assert.equal((await browser.pass()).status, 429);
  API_LIMIT.open = true;
  CHECK_LIMIT.open = false;
  assert.equal((await browser.pass()).status, 429);
  assert.equal((await browser.vote()).status, 200);
  CHECK_LIMIT.open = true;
  assert.equal((await browser.pass()).status, 204);
});

test('a request body over the limit is refused before it is read in full', async () => {
  const { call } = await arena();
  const huge = JSON.stringify({ path: '/', referrer: 'x'.repeat(700 * 1024) });
  const refused = await call('/api/hit', { method: 'POST', body: huge });
  assert.equal(refused.status, 413);
  assert.equal(refused.data.code, 'too_big');
  // Without a length to go on, it is counted as it arrives.
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < 20; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(64 * 1024)));
      controller.close();
    },
  });
  const chunked = await call('/api/hit', { method: 'POST', body: stream });
  assert.equal(chunked.status, 413);
  // An array is not an object.
  assert.equal((await call('/api/hit', { method: 'POST', body: '[1,2]' })).status, 400);
});

test('only a real JSON content type is accepted, and API answers are never sniffed', async () => {
  const { call } = await arena();
  const sneaky = await call('/api/hit', { method: 'POST', body: '{"path":"/"}', headers: { 'Content-Type': 'text/plain; x=application/json' } });
  assert.equal(sneaky.status, 415);
  assert.equal((await call('/api/hit', { method: 'POST', body: { path: '/' }, headers: { 'Content-Type': 'application/json; charset=utf-8' } })).status, 204);
  assert.equal((await call('/api/leaderboard')).headers.get('X-Content-Type-Options'), 'nosniff');
});

test('another site can’t deal pairs in its visitors’ names', async () => {
  const { call, one } = await arena();
  const embedded = await call('/api/matchup', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(embedded.status, 403);
  assert.equal(one(`SELECT COUNT(*) AS n FROM matchups`).n, 0);
  assert.equal((await call('/api/matchup', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
});

test('names and notes with control characters are refused', async () => {
  const { call, one, session } = await arena();
  const apply = (extra) => call('/api/partners/apply', { method: 'POST', cookie: session, body: { creditPlatform: 'discord', creditHandle: 'ada.draws', ...extra } });
  const escape = await apply({ creditHandle: 'name\u001b[2Jx' });
  assert.equal(escape.status, 400);
  assert.equal(escape.data.code, 'credit');
  const bidi = await apply({ setup: 'Codex ‮gnp.exe' });
  assert.equal(bidi.status, 400);
  assert.equal(bidi.data.code, 'setup');
  assert.equal(one(`SELECT COUNT(*) AS n FROM partners`).n, 0);
  assert.equal((await apply({ setup: 'Codex CLI on a Pro plan' })).status, 201);
});

test('the review queue has a ceiling', async () => {
  const { call, DB, one, session } = await arena();
  const at = new Date().toISOString();
  // Ada has applied to be a partner; until we decide, her drawings wait for review like anyone's.
  DB.sqlite
    .prepare(
      `INSERT INTO partners (id, provider, subject, credit_platform, credit_handle, setup, status, created_at, updated_at)
       VALUES ('ada', 'google', 'g-ada', 'x', 'ada_draws', 'how', 'pending', ?, ?)`,
    )
    .run(at, at);
  const row = DB.sqlite.prepare(
    `INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES (?, 'fox', 'alpha', '<svg/>', ?, 'pending', 'community', ?)`,
  );
  // Other applicants have filled the queue.
  DB.sqlite
    .prepare(
      `INSERT INTO partners (id, provider, subject, credit_platform, credit_handle, setup, status, created_at, updated_at)
       VALUES ('filler', 'google', 'g-filler', 'x', 'filler', 'how', 'pending', ?, ?)`,
    )
    .run(at, at);
  for (let i = 0; i < 2000; i++) row.run(`queued-${i}`, `queued-${i}`, at);
  DB.sqlite.prepare(`UPDATE entries SET partner_id = 'filler' WHERE id LIKE 'queued-%'`).run();
  const full = await call('/api/partners/drawings', { method: 'POST', cookie: session, body: { model: 'alpha', prompt: 'fox', svg: svg('late') } });
  assert.equal(full.status, 503);
  assert.equal(full.data.code, 'queue_full');
  assert.equal(one(`SELECT COUNT(*) AS n FROM entries WHERE partner_id = 'ada'`).n, 0);
  // Applicants only crowd out other applicants: once Ada is approved, her drawing is taken.
  DB.sqlite.prepare(`UPDATE partners SET status = 'approved' WHERE id = 'ada'`).run();
  const approved = await call('/api/partners/drawings', { method: 'POST', cookie: session, body: { model: 'alpha', prompt: 'fox', svg: svg('late') } });
  assert.notEqual(approved.data?.code, 'queue_full');
});

test('page views from made-up referrers can’t add rows without end', async () => {
  const { call, DB, one } = await arena();
  const day = new Date().toISOString().slice(0, 10);
  const row = DB.sqlite.prepare(`INSERT INTO page_views (day, path, referrer, views) VALUES (?, '/', ?, 1)`);
  for (let i = 0; i < 2000; i++) row.run(day, `site${i}.example`);
  await call('/api/hit', { method: 'POST', body: { path: '/', referrer: 'https://new-site.example/' } });
  assert.equal(one(`SELECT COUNT(*) AS n FROM page_views WHERE referrer = 'new-site.example'`).n, 0);
  assert.equal(one(`SELECT views FROM page_views WHERE referrer = 'other'`).views, 1);
  // A referrer already on today's list still counts under its own name.
  await call('/api/hit', { method: 'POST', body: { path: '/', referrer: 'https://site7.example/' } });
  assert.equal(one(`SELECT views FROM page_views WHERE referrer = 'site7.example'`).views, 2);
});

test('the cron clears out page views older than 400 days', async () => {
  const { worker, env, DB, one } = await arena();
  DB.sqlite.prepare(`INSERT INTO page_views (day, path, referrer, views) VALUES ('2020-01-01', '/', '', 5), (?, '/', '', 5)`).run(new Date().toISOString().slice(0, 10));
  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
  await Promise.all(jobs);
  assert.equal(one(`SELECT COUNT(*) AS n FROM page_views`).n, 1);
});

test('a vote shows in the count on the next read, even where the answer is cached', async () => {
  // Cloudflare's cache at one location, as the Worker sees it.
  const kept = new Map();
  globalThis.caches = {
    default: {
      match: async (key) => kept.get(key.url)?.clone(),
      put: async (key, response) => void kept.set(key.url, response),
      delete: async (key) => kept.delete(key.url),
    },
  };
  try {
    const { call, visitor } = await arena();
    const browser = visitor();
    await browser.vote();
    const first = await call('/api/leaderboard');
    assert.equal(first.data.votes, 1);
    // Browsers keep nothing; the location keeps its copy for two seconds.
    assert.equal(first.headers.get('Cache-Control'), 'no-store');
    assert.equal(kept.get(`${SITE}/api/leaderboard`).headers.get('Cache-Control'), 'public, max-age=2');
    assert.equal((await call('/api/leaderboard')).headers.get('Cache-Control'), 'no-store'); // served from the copy

    await browser.vote();
    assert.equal((await call('/api/leaderboard')).data.votes, 2);
  } finally {
    delete globalThis.caches;
  }
});

test('every other read has an edge limit of its own', async () => {
  const { call, env } = await arena();
  env.READ_LIMIT = limiter();
  assert.equal((await call('/api/leaderboard')).status, 200);
  env.READ_LIMIT.open = false;
  for (const path of ['/api/leaderboard', '/api/sources', '/api/partners/apply', '/api/entries/fox-alpha.svg']) {
    const refused = await call(path);
    assert.equal(refused.status, 429, path);
  }
  // Votes and deals have their own limit and aren't held to this one.
  assert.equal((await call('/api/matchup')).status, 200);
});

test('once the leaderboard opens it stays open when a new model joins', async () => {
  const { call, DB, one } = await arena();
  const at = new Date().toISOString();
  // Enough votes, and enough for every model, as the ratings record them.
  DB.sqlite.prepare(`UPDATE meta SET value = '1200' WHERE key = 'votes_total'`).run();
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('ratings_votes', '1200'), ('ratings_at', ?)`).run(at);
  const rating = DB.sqlite.prepare(`INSERT INTO ratings (model_id, rating, low, high, rank, votes, wins, losses, ties) VALUES (?, 1000, 950, 1050, 1, 480, 240, 240, 0)`);
  for (const id of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) rating.run(id);
  assert.equal((await call('/api/leaderboard')).data.locked, undefined);
  assert.ok(one(`SELECT value FROM meta WHERE key = 'board_opened_at'`));

  // A newcomer with no votes yet.
  DB.sqlite.prepare(`INSERT INTO models (id, name, provider, created_at) VALUES ('foxtrot', 'FOXTROT', 'Lab', ?)`).run(at);
  DB.sqlite.prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES ('fox-foxtrot', 'fox', 'foxtrot', ?, 'hash-fox-foxtrot', 'live', 'house', ?)`).run(svg('new'), at);
  DB.sqlite.prepare(`INSERT INTO ratings (model_id, rating, low, high, rank, votes, wins, losses, ties) VALUES ('foxtrot', 1000, 600, 1400, 1, 0, 0, 0, 0)`).run();
  const board = await call('/api/leaderboard');
  assert.equal(board.data.locked, undefined);
  assert.ok(Array.isArray(board.data.models));
});


/* Reasoning effort ---------------------------------------------------------- */

test('the reveal says what setting each drawing was made at, and names stay clean', async () => {
  const { visitor, DB, one } = await arena({ models: ['alpha', 'bravo'], prompts: ['fox'] });
  DB.sqlite.prepare(`UPDATE entries SET effort = 'xhigh' WHERE id = 'fox-alpha'`).run();
  const voted = await visitor().vote();
  assert.equal(voted.status, 200);
  const row = one(`SELECT left_entry FROM matchups`);
  const [alpha, bravo] = row.left_entry === 'fox-alpha' ? [voted.data.left, voted.data.right] : [voted.data.right, voted.data.left];
  assert.equal(alpha.effort, 'xhigh');
  assert.deepEqual(alpha.model, { id: 'alpha', name: 'ALPHA', provider: 'Lab', prerelease: false, efforts: ['xhigh'] });
  // A drawing whose setting isn't known says so with null, and its model lists none.
  assert.equal(bravo.effort, null);
  assert.deepEqual(bravo.model, { id: 'bravo', name: 'BRAVO', provider: 'Lab', prerelease: false, efforts: [] });
});

test('the leaderboard lists each model’s settings, most common first, from its live drawings', async () => {
  const { call, visitor, worker, env, DB } = await arena({ vars: { LEADERBOARD_OPEN: '1' } });
  const set = (effort, where) => DB.sqlite.prepare(`UPDATE entries SET effort = ? WHERE ${where}`).run(effort);
  // Alpha: three at xhigh and one at max. Bravo: all at high. Charlie: one known. The rest: none known.
  set('xhigh', `model_id = 'alpha'`);
  set('max', `id = 'kite-alpha'`);
  set('high', `model_id = 'bravo'`);
  set('max', `id = 'fox-charlie'`);
  // A setting only a drawing that has been taken out was made at doesn't count.
  DB.sqlite.prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, effort, created_at) VALUES ('old-bravo', 'fox', 'bravo', ?, 'hash-old-bravo', 'retired', 'house', 'low', ?)`).run(svg('old'), new Date().toISOString());

  const browser = visitor();
  for (let i = 0; i < 40; i++) await browser.vote(i % 3 ? 'left' : 'right');
  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
  await Promise.all(jobs);

  const board = await call('/api/leaderboard');
  const by = new Map(board.data.models.map((m) => [m.id, m]));
  assert.equal(by.size, 5);
  assert.deepEqual(by.get('alpha').efforts, ['xhigh', 'max']);
  assert.deepEqual(by.get('bravo').efforts, ['high']);
  assert.deepEqual(by.get('charlie').efforts, ['max']);
  assert.deepEqual(by.get('delta').efforts, []);
  assert.equal(by.get('alpha').name, 'ALPHA');

  // Flip the balance and the order follows.
  set('max', `model_id = 'alpha' AND id != 'fox-alpha'`);
  const { default: again } = await import(`../worker/index.js?copy=effort-order`);
  const later = await again.fetch(new Request(`${SITE}/api/leaderboard`), env, { waitUntil() {} });
  assert.deepEqual((await later.json()).models.find((m) => m.id === 'alpha').efforts, ['max', 'xhigh']);

  // No model's drawing rides along: it would say which model drew it.
  for (const model of board.data.models) assert.equal('favorite' in model, false, model.id);
});

/* Signing in ---------------------------------------------------------------- */

const KAI = { p: 'discord', s: '123456789012345678', e: 'kai@example.com', v: 1, n: 'Kai', d: 'kernel.kai' };

test('GET /api/partners/apply says who is signed in, and nothing more', async () => {
  const { call, session, signedIn } = await arena();
  assert.deepEqual((await call('/api/partners/apply')).data, { providers: { google: false, discord: false }, me: null, application: null });
  assert.deepEqual((await call('/api/partners/apply', { cookie: session })).data.me, { provider: 'google', name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true, discordHandle: null });
  assert.deepEqual((await call('/api/partners/apply', { cookie: await signedIn(KAI) })).data.me, { provider: 'discord', name: 'Kai', email: 'kai@example.com', emailVerified: true, discordHandle: 'kernel.kai' });
});

test('the Launch pad and its paste form are gone: their routes are a JSON 404 and keep nothing', async () => {
  const { call, one, session } = await arena();
  const gone = [
    ['POST', '/api/launch/runs', { prompt: 'fox', modelName: 'lab/vela', svg: svg('run'), private: false, run: { style: 'chat' } }],
    ['GET', '/api/launch/mine'],
    ['POST', '/api/launch/permit', { id: 'anything', answer: 'host' }],
    ['POST', '/api/submissions', { prompt: 'fox', model: 'alpha', svg: svg('pasted') }],
    ['GET', '/api/submit-options'],
    ['GET', '/api/me'],
  ];
  for (const [method, path, body] of gone) {
    // Signed in, as sending from the Launch pad needed: a route still there would answer otherwise.
    const answer = await call(path, { method, body, cookie: session });
    assert.equal(answer.status, 404, `${method} ${path}`);
    assert.equal(answer.data.error, 'No such endpoint.', `${method} ${path}`);
  }
  assert.equal(one(`SELECT COUNT(*) AS n FROM entries WHERE source = 'community'`).n, 0);
  assert.equal(one(`SELECT COUNT(*) AS n FROM launches`).n + one(`SELECT COUNT(*) AS n FROM submitters`).n, 0);
});

test('migration 0009 labels the drawings that were already there', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { DatabaseSync } = await import('node:sqlite');
  const folder = new URL('../migrations/', import.meta.url);
  const files = readdirSync(folder).filter((f) => f.endsWith('.sql')).sort();
  const db = new DatabaseSync(':memory:');
  for (const file of files.filter((f) => f < '0009')) db.exec(readFileSync(new URL(file, folder), 'utf8'));

  const at = new Date().toISOString();
  for (const id of ['claude-opus-5-5', 'gemini-4-carbon']) db.prepare(`INSERT INTO models (id, name, created_at) VALUES (?, ?, ?)`).run(id, id, at);
  db.prepare(`INSERT INTO prompts (id, text, created_at) VALUES ('fox', 'A fox', ?)`).run(at);
  const add = db.prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, launch, created_at) VALUES (?, 'fox', ?, 'svg', ?, 'live', ?, ?, ?)`);
  add.run('opus', 'claude-opus-5-5', 'h1', 'house', null, at);
  add.run('carbon', 'gemini-4-carbon', 'h2', 'house', null, at);
  add.run('pasted', 'claude-opus-5-5', 'h3', 'community', null, at);
  add.run('launched', 'claude-opus-5-5', 'h4', 'community', JSON.stringify({ effort: 'High', runs: 1 }), at);
  add.run('unset', 'claude-opus-5-5', 'h5', 'community', JSON.stringify({ effort: null }), at);
  add.run('odd', 'claude-opus-5-5', 'h6', 'community', JSON.stringify({ effort: '<i>max</i>' }), at);

  for (const file of files.filter((f) => f >= '0009')) db.exec(readFileSync(new URL(file, folder), 'utf8'));
  const efforts = Object.fromEntries(db.prepare(`SELECT id, effort FROM entries`).all().map((row) => [row.id, row.effort]));
  assert.deepEqual(efforts, { opus: 'max', carbon: 'high', pasted: null, launched: 'high', unset: null, odd: null });
});

test('after a vote, the pair can be judged by criterion, by the browser that voted', async () => {
  const { call, visitor, one, DB } = await arena({ prompts: ['fox'], models: ['alpha', 'beta'], vars: { LEADERBOARD_OPEN: '1' } });
  const browser = visitor();
  const dealt = await browser.deal();
  const id = dealt.data.matchup.id;
  const judge = (picks, cookie = browser.cookie) => call('/api/criteria', { method: 'POST', cookie, body: { matchup: id, picks } });

  // Not before the vote.
  assert.equal((await judge({ scale: 'left' })).data.code, 'no_vote');

  // The pair says what it can be judged on before the vote: neither SVG moves, so not motion.
  assert.deepEqual(dealt.data.matchup.criteria, ['construction', 'form', 'light', 'color', 'texture', 'scale', 'finish']);
  browser.look(id);
  // Judgments made before voting go in with the vote; one that makes no sense is dropped, the vote stands.
  const voted = (await call('/api/votes', { method: 'POST', cookie: browser.cookie, body: { matchup: id, outcome: 'left', picks: { finish: 'right', motion: 'left', scale: 'nope' } } }));
  assert.equal(voted.status, 200);
  assert.deepEqual(DB.sqlite.prepare(`SELECT criterion, outcome FROM criteria_votes`).all().map((r) => ({ ...r })), [{ criterion: 'finish', outcome: 'right' }]);
  assert.equal((await judge({ finish: null })).status, 200);
  assert.deepEqual(voted.data.criteria, ['construction', 'form', 'light', 'color', 'texture', 'scale', 'finish']);

  assert.deepEqual((await judge({ scale: 'left', color: 'tie' })).data, { saved: 2 });
  // Sending one again changes it; null takes it back.
  assert.equal((await judge({ scale: 'right', color: null })).status, 200);
  assert.deepEqual(DB.sqlite.prepare(`SELECT criterion, outcome FROM criteria_votes`).all().map((r) => ({ ...r })), [{ criterion: 'scale', outcome: 'right' }]);

  assert.equal((await judge({ motion: 'left' })).status, 400);
  assert.equal((await judge({ sparkle: 'left' })).status, 400);
  assert.equal((await judge({ scale: 'both_bad' })).status, 400);
  assert.equal((await judge({})).status, 400);
  assert.equal((await judge({ scale: 'left' }, '')).status, 403);
  assert.equal((await judge({ scale: 'left' }, `vb_voter=${'0'.repeat(32)}`)).status, 403);

  // The chart: the loser of the vote can still win a criterion.
  const chart = (await call('/api/criteria')).data;
  assert.equal(chart.judgments, 1);
  assert.equal(chart.criteria.length, 8);
  const stored = one(`SELECT left_model, right_model FROM votes`);
  const by = Object.fromEntries(chart.models.map((m) => [m.id, m.criteria.scale]));
  assert.deepEqual(by[stored.right_model], { judgments: 1, wins: 1, losses: 0, ties: 0 });
  assert.deepEqual(by[stored.left_model], { judgments: 1, wins: 0, losses: 1, ties: 0 });

  // A voided vote takes its judgments with it.
  DB.sqlite.prepare(`UPDATE votes SET counted = 0`).run();
  assert.equal((await call('/api/criteria')).data.judgments, 0);

  // And the pair closes after a while.
  DB.sqlite.prepare(`UPDATE votes SET created_at = ?`).run(new Date(Date.now() - 31 * 60 * 1000).toISOString());
  assert.equal((await judge({ scale: 'left' })).status, 410);
});

test('motion is judged when one of the pair moves, and the criteria chart is closed while the leaderboard is', async () => {
  const { call, visitor, DB } = await arena({ prompts: ['fox'], models: ['alpha', 'beta'] });
  DB.sqlite.prepare(`UPDATE entries SET svg = ? WHERE id = 'fox-alpha'`).run('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"><animate attributeName="x" values="0;1;0" dur="1s" repeatCount="indefinite"/></rect></svg>');
  const browser = visitor();
  const voted = await browser.vote('tie');
  assert.ok(voted.data.criteria.includes('motion'));
  const id = DB.sqlite.prepare(`SELECT matchup_id FROM votes`).get().matchup_id;
  assert.equal((await call('/api/criteria', { method: 'POST', cookie: browser.cookie, body: { matchup: id, picks: { motion: 'left' } } })).status, 200);
  assert.equal((await call('/api/criteria')).data.locked, true);
});
