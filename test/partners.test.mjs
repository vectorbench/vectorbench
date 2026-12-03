// Partners end to end: applying (signed in with Google or Discord), sending
// drawings while signed in or with a key, and those drawings joining the one
// pool: dealt against anyone's, counted in the one ranking.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { effortLabel, partnerNotice, readPartnerKey, readSet, SetupError } from '../worker/partner.js';
import { prompts } from '../bench.config.mjs';

const SITE = 'https://vectorbench.ai';
const KEYS = { GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', DISCORD_CLIENT_ID: 'd-id', DISCORD_CLIENT_SECRET: 'd-secret' };
const PEOPLE = {
  'google-ada': { sub: '1081', email: 'Ada@Example.com', email_verified: true, name: 'Ada Lovelace' },
  'google-bob': { sub: '2002', email: 'bob@example.com', email_verified: true, name: 'Bob' },
};
const PROMPTS = ['fox', 'clock', 'tower'];
const MODELS = [
  { id: 'astra', name: 'Astra', provider: 'OpenAI' },
  { id: 'sol', name: 'Sol', provider: 'OpenAI' },
  { id: 'fable', name: 'Fable', provider: 'Anthropic' },
  { id: 'opus', name: 'Opus', provider: 'Anthropic' },
  { id: 'muse', name: 'Muse', provider: 'Meta' },
];
const svg = (label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${label}</title><rect width="10" height="10"/></svg>`;

const SET = { model: 'astra', effort: 'Max', madeWith: 'Codex CLI 0.98.0 on a Pro plan' };

let copies = 0;

function providers(t) {
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/token')) {
      const form = Object.fromEntries(init.body);
      if (!PEOPLE[form.code]) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: `token-for-${form.code}`, token_type: 'Bearer' });
    }
    return Response.json(PEOPLE[init.headers.Authorization.replace('Bearer token-for-', '')]);
  });
}

async function site() {
  const { default: worker } = await import(`../worker/index.js?partners=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  for (const m of MODELS) DB.sqlite.prepare(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, ?, ?)`).run(m.id, m.name, m.provider, at);
  for (const p of PROMPTS) DB.sqlite.prepare(`INSERT INTO prompts (id, text, created_at) VALUES (?, ?, ?)`).run(p, `A ${p}`, at);
  const sent = [];
  const env = { DB, ASSETS: { fetch: async () => new Response('a static page') }, EMAIL: { send: async (message) => sent.push(message) }, ...KEYS };

  async function call(path, { method = 'GET', body, cookie, headers = {} } = {}) {
    const background = [];
    const request = new Request(SITE + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await worker.fetch(request, env, { waitUntil: (job) => background.push(job) });
    await Promise.all(background);
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: response.status, headers: response.headers, data };
  }

  /** One browser, keeping its cookies. */
  function browser() {
    const jar = new Map();
    const cookie = () => [...jar].map(([n, v]) => `${n}=${v}`).join('; ') || undefined;
    const keep = (response) => {
      for (const set of response.headers.getSetCookie()) {
        const [pair] = set.split(';');
        const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
        if (value && !/Max-Age=0/.test(set)) jar.set(name, value);
        else jar.delete(name);
      }
      return response;
    };
    const self = {
      get: async (path) => keep(await call(path, { cookie: cookie() })),
      post: async (path, body = {}) => keep(await call(path, { method: 'POST', body, cookie: cookie(), headers: { Origin: SITE } })),
      async signIn(code, back = '/partners') {
        const start = await self.get(`/api/auth/google/start?return=${back}`);
        const state = new URL(start.headers.get('Location')).searchParams.get('state');
        return self.get(`/api/auth/google/callback?code=${code}&state=${encodeURIComponent(state)}`);
      },
      apply: (fields = {}) =>
        self.post('/api/partners/apply', { creditPlatform: 'x', creditHandle: 'ada_draws', setup: 'Codex CLI on a Pro plan, every prompt fresh.', ...fields }),
      // Voting, as in test/api.test.mjs.
      deal: async () => keep(await call('/api/matchup', { cookie: cookie() })),
      async vote(outcome = 'left') {
        const dealt = await self.deal();
        if (!dealt.data.matchup) return dealt;
        DB.sqlite.prepare(`UPDATE matchups SET created_at = ? WHERE id = ?`).run(new Date(Date.now() - 5000).toISOString(), dealt.data.matchup.id);
        return keep(await call('/api/votes', { method: 'POST', body: { matchup: dealt.data.matchup.id, outcome }, cookie: cookie() }));
      },
    };
    return self;
  }

  /** A partner with a key: the one call scripts make, with no cookie. */
  const withKey = (key) => ({
    get: (path) => call(path, { headers: { Authorization: `Bearer ${key}` } }),
    post: (path, body) => call(path, { method: 'POST', body, headers: { Authorization: `Bearer ${key}` } }),
  });

  const one = (sql, ...params) => DB.sqlite.prepare(sql).get(...params);
  const decide = (status, id = one(`SELECT id FROM partners`).id) =>
    DB.sqlite.prepare(`UPDATE partners SET status = ?, decided_at = ?, notified_at = NULL WHERE id = ?`).run(status, new Date().toISOString(), id);
  async function cron() {
    const jobs = [];
    await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
    await Promise.all(jobs);
  }

  /** Signs Ada in, has her approved, and collects her key. */
  async function partner(t, { code = 'google-ada' } = {}) {
    const me = browser();
    await me.signIn(code);
    assert.equal((await me.apply()).status, 201);
    decide('approved', one(`SELECT id FROM partners WHERE subject = ?`, PEOPLE[code].sub).id);
    const issued = await me.post('/api/partners/key');
    assert.equal(issued.status, 201);
    return { browser: me, key: issued.data.key, api: withKey(issued.data.key) };
  }

  return { worker, env, DB, sent, call, browser, withKey, one, decide, cron, partner };
}

/** Our own drawings, live: every prompt by every model. */
function houseDrawings(DB) {
  const at = new Date().toISOString();
  for (const p of PROMPTS) {
    for (const m of MODELS) {
      DB.sqlite.prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES (?, ?, ?, ?, ?, 'live', 'house', ?)`)
        .run(`${p}-${m.id}`, p, m.id, svg(`${p} by ${m.id}`), `house-${p}-${m.id}`, at);
    }
  }
}

test('a set of drawings names a listed model; the reasoning setting and the rest are optional', () => {
  const models = MODELS.map((m) => ({ ...m, active: 1 }));
  const ok = readSet(SET, { models });
  assert.deepEqual(ok, { model: 'astra', effort: 'Max', params: { madeWith: SET.madeWith } });
  assert.deepEqual(readSet({ model: 'muse', effort: 'high' }, { models }), { model: 'muse', effort: 'high', params: {} }, 'any listed model, with nothing else said');
  const refused = (change) => {
    try {
      readSet({ ...SET, ...change }, { models });
    } catch (error) {
      assert.ok(error instanceof SetupError);
      return error.field;
    }
    return null;
  };
  assert.equal(refused({ model: 'unlisted' }), 'model');
  assert.equal(refused({ effort: '' }), null);
  assert.deepEqual(readSet({ model: 'muse' }, { models }), { model: 'muse', effort: '', params: {} }, 'no setting said');
  assert.equal(refused({ effort: 'x'.repeat(31) }), 'effort');
  assert.equal(refused({ madeWith: 'x'.repeat(201) }), 'madeWith');
  assert.equal(refused({ notes: 'bad‮characters' }), 'notes');
});

test('a retired model takes no new drawings', () => {
  assert.throws(() => readSet(SET, { models: MODELS.map((m) => ({ ...m, active: 0 })) }), SetupError);
  assert.equal(effortLabel(' Max '), 'max');
  assert.equal(effortLabel('the highest one there is, thinking mode'), null);
  assert.equal(readPartnerKey(`Bearer vbp_${'a'.repeat(40)}`), `vbp_${'a'.repeat(40)}`);
  assert.equal(readPartnerKey('Bearer vbp_short'), null);
});

test('the credit needs a sign-in, and can’t be changed once we’ve decided', async (t) => {
  providers(t);
  const { browser, decide, one, cron, sent } = await site();
  const visitor = browser();

  const before = await visitor.get('/api/partners/apply');
  assert.equal(before.data.me, null);
  assert.equal(before.data.application, null);
  assert.equal(before.data.harnesses, undefined);
  assert.equal((await visitor.apply()).status, 401);

  // Signing in from /partners comes back to /partners.
  const back = await visitor.signIn('google-ada');
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('Location'), '/partners');

  // Nothing recorded yet: the lists to send with are there, sending is not.
  const lists = await visitor.get('/api/partners/me');
  assert.equal(lists.status, 200);
  assert.equal(lists.data.partner, null);
  assert.equal(lists.data.models.length, MODELS.length);
  assert.equal((await visitor.post('/api/partners/drawings', { ...SET, prompt: 'fox', svg: svg('too early') })).data.code, 'no_credit');
  assert.equal((await visitor.apply({ setup: '' })).status, 201, 'a credit is all it takes');
  assert.equal((await visitor.apply({ creditHandle: '' })).data.code, 'credit');
  const sentIt = await visitor.apply();
  assert.equal(sentIt.status, 200);
  assert.equal(sentIt.data.application.status, 'pending');
  assert.equal((await visitor.apply({ setup: 'Changed my mind about the details.' })).status, 200, 'editable while pending');

  // Before we've decided: drawings can be sent and wait; there is no key yet.
  assert.equal((await visitor.post('/api/partners/key')).data.code, 'not_approved');
  assert.equal((await visitor.get('/api/partners/me')).data.partner.status, 'pending');
  const early = await visitor.post('/api/partners/drawings', { ...SET, prompt: 'fox', svg: svg('early') });
  assert.equal(early.status, 201);
  assert.equal(early.data.drawing.status, 'pending');
  decide('declined');
  assert.equal((await visitor.post('/api/partners/drawings', { ...SET, prompt: 'clock', svg: svg('after a no') })).status, 403);
  decide('approved');
  assert.equal((await visitor.apply()).data.code, 'decided');

  await cron();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ada@example.com');
  assert.match(sent[0].subject, /VectorBench partner/);
  assert.ok(one(`SELECT notified_at FROM partners`).notified_at);
  await cron();
  assert.equal(sent.length, 1, 'emailed once');

  const issued = await visitor.post('/api/partners/key');
  assert.equal(issued.status, 201);
  assert.match(issued.data.key, /^vbp_[0-9a-f]{40}$/);
  assert.notEqual(one(`SELECT key_hash FROM partners`).key_hash, issued.data.key, 'only a hash is kept');
  assert.equal((await visitor.post('/api/partners/key')).data.code, 'slow_down', 'not another one straight away');
  assert.equal((await visitor.get('/api/partners/apply')).data.application.hasKey, true);
});

test('an approved partner sends drawings signed in, with no key; they wait for review and the first answer stands', async (t) => {
  providers(t);
  const { partner, browser, withKey, one, DB, call } = await site();
  const { browser: ada, api } = await partner(t);

  assert.equal((await call('/api/partners/me')).status, 401, 'no sign-in, no key');
  assert.equal((await withKey(`vbp_${'0'.repeat(40)}`).get('/api/partners/me')).status, 401);
  assert.equal((await withKey('nonsense').get('/api/partners/me')).status, 401);
  const stranger = browser();
  await stranger.signIn('google-bob');
  assert.equal((await stranger.get('/api/partners/me')).data.partner, null, 'signed in, nothing sent yet');

  const me = await ada.get('/api/partners/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.data.partner.credit, { platform: 'x', handle: 'ada_draws', url: 'https://x.com/ada_draws' });
  assert.deepEqual(me.data.models.map((m) => m.id).sort(), MODELS.map((m) => m.id).sort(), 'any listed model');
  assert.deepEqual(me.data.prompts.map((p) => p.id).sort(), [...PROMPTS].sort());
  assert.deepEqual(me.data.sent, []);

  const send = (fields) => ada.post('/api/partners/drawings', { ...SET, prompt: 'fox', svg: svg('ada fox'), ...fields });
  assert.equal((await send({ model: 'unlisted' })).data.code, 'model');
  assert.equal((await send({ effort: 'x'.repeat(31) })).data.code, 'effort');
  assert.equal((await send({ prompt: 'unicorn' })).data.code, 'prompt');
  assert.equal((await send({ svg: '<svg><script>alert(1)</script></svg>' })).data.code, 'svg');
  assert.equal((await send({ log: 'x'.repeat(250_001) })).data.code, 'log');
  assert.equal(one(`SELECT COUNT(*) AS n FROM partner_setups`).n, 0, 'a refused drawing records nothing');
  const first = await send({ ranAt: '2026-11-17T10:00:00Z', durationSeconds: 312, tokens: 48000, log: 'session transcript' });
  assert.equal(first.status, 201);
  assert.equal(first.data.drawing.status, 'pending');
  const entry = one(`SELECT * FROM entries WHERE id = ?`, first.data.drawing.id);
  assert.equal(entry.model_id, 'astra');
  assert.equal(entry.dataset_ok, 0, 'not in the open dataset unless the partner ticked the box');
  assert.equal(entry.effort, 'max');
  assert.equal(entry.source, 'community');
  assert.equal(entry.credit_handle, 'ada_draws');
  assert.deepEqual(JSON.parse(entry.run), { ranAt: '2026-11-17T10:00:00.000Z', durationSeconds: 312, tokens: 48000, log: 'session transcript' });
  const set = one(`SELECT * FROM partner_setups WHERE id = ?`, entry.setup_id);
  assert.equal(set.model_id, 'astra');
  assert.equal(set.effort, 'Max');
  assert.deepEqual(JSON.parse(set.params), { madeWith: SET.madeWith });

  const again = await send({ svg: svg('a second try') });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'duplicate');
  // Even at another setting, or sent with the key.
  assert.equal((await send({ svg: svg('third'), effort: 'high' })).data.code, 'duplicate');
  assert.equal((await api.post('/api/partners/drawings', { ...SET, prompt: 'fox', svg: svg('fourth') })).data.code, 'duplicate');
  assert.equal((await send({ prompt: 'clock' })).data.code, 'same_svg');
  const ticked = await api.post('/api/partners/drawings', { ...SET, prompt: 'clock', svg: svg('ada clock'), openData: true });
  assert.equal(ticked.status, 201, 'the key sends too');
  assert.equal(one(`SELECT dataset_ok FROM entries WHERE id = ?`, ticked.data.drawing.id).dataset_ok, 1, 'ticked for the open dataset');
  assert.equal(one(`SELECT COUNT(*) AS n FROM partner_setups`).n, 1, 'one record for the model at that setting');
  // Another model of any lab, from the same partner.
  assert.equal((await send({ model: 'fable', svg: svg('fable fox') })).status, 201);

  const listed = await ada.get('/api/partners/me');
  assert.deepEqual(
    listed.data.sent.map((s) => [s.model, s.drawings.map((d) => [d.prompt, d.status])]),
    [['astra', [['fox', 'pending'], ['clock', 'pending']]], ['fable', [['fox', 'pending']]]],
  );

  // Suspended, neither the sign-in nor the key sends.
  DB.sqlite.prepare(`UPDATE partners SET status = 'suspended'`).run();
  assert.equal((await api.get('/api/partners/me')).status, 401);
  assert.equal((await ada.get('/api/partners/me')).status, 403);
});

test('partners’ drawings join the one pool: they meet ours, and every vote counts toward the one ranking', async (t) => {
  providers(t);
  const { partner, browser, one, DB, call } = await site();
  houseDrawings(DB);
  const ada = await partner(t);
  for (const model of ['astra', 'sol', 'fable']) {
    for (const p of PROMPTS) {
      const sent = await ada.browser.post('/api/partners/drawings', { ...SET, model, prompt: p, svg: svg(`${p} by ${model}, from ada`) });
      assert.equal(sent.status, 201, JSON.stringify(sent.data));
    }
  }
  // Reviewed and put live.
  DB.sqlite.prepare(`UPDATE entries SET status = 'live' WHERE partner_id IS NOT NULL`).run();
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('board_opened_at', ?)`).run(new Date().toISOString());

  const voter = browser();
  let votes = 0;
  let mixed = 0;
  let credited = 0;
  for (let i = 0; i < 120; i++) {
    const answer = await voter.vote('left');
    if (!answer.data?.left) break;
    votes += 1;
    const sides = [answer.data.left, answer.data.right];
    assert.notEqual(sides[0].model.id, sides[1].model.id, 'never a model against itself');
    for (const side of sides) {
      assert.equal(side.harness, undefined, 'no agent is named');
      assert.equal(side.track, undefined);
    }
    assert.equal(answer.data.track, undefined);
    const fromAda = sides.filter((s) => s.credit?.handle === 'ada_draws').length;
    credited += fromAda;
    if (fromAda === 1) mixed += 1;
  }
  assert.ok(votes > 20);
  assert.ok(credited > 0, 'partners’ drawings are dealt, credited');
  assert.ok(mixed > 0, 'a partner’s drawing meets one of ours');
  assert.equal(one(`SELECT value FROM meta WHERE key = 'votes_total'`).value, String(votes));
  assert.equal(one(`SELECT COALESCE(SUM(wins_a + wins_b + ties), 0) AS n FROM pair_counts`).n, votes);

  const board = await call('/api/leaderboard');
  assert.equal(board.status, 200);
  assert.equal(board.data.votes, votes);
  assert.equal(board.data.track, undefined);
  assert.ok(board.data.models.every((m) => m.harnesses === undefined));
  assert.equal(JSON.stringify(board.data).includes('preferred'), false);
});

test('a suspended partner’s drawings are no longer dealt', async (t) => {
  providers(t);
  const { partner, browser, DB } = await site();
  const ada = await partner(t);
  for (const model of ['astra', 'sol']) {
    await ada.api.post('/api/partners/drawings', { ...SET, model, prompt: 'fox', svg: svg(`fox by ${model}`) });
  }
  DB.sqlite.prepare(`UPDATE entries SET status = 'live'`).run();
  DB.sqlite.prepare(`UPDATE partners SET status = 'suspended'`).run();
  const dealt = await browser().deal();
  assert.equal(dealt.data.matchup, null);
  assert.equal(dealt.data.reason, 'empty');
});

test('the approval email says how to send drawings, and what the partner gets', () => {
  const { subject, text } = partnerNotice({
    status: 'approved',
    link: `${SITE}/partners`,
    partner: { name: 'Sam Rivera', credit_platform: 'x', credit_handle: 'samdraws' },
  });
  assert.match(subject, /VectorBench partner/);
  assert.match(text, /^Hi Sam,/);
  assert.match(text, /@samdraws on X/);
  assert.match(text, new RegExp(`whole set of ${prompts.length} SVGs`));
  assert.match(text, /@VectorBench/);
  assert.match(text, /https:\/\/vectorbench\.ai\/partners\n/);
  assert.doesNotMatch(`${subject} ${text}`, /vbp_|harness/i);
  // Without a row to go on, it still reads.
  assert.doesNotMatch(partnerNotice({ status: 'approved', link: `${SITE}/partners` }).text, /undefined|null/);
  assert.doesNotMatch(partnerNotice({ status: 'declined', link: `${SITE}/partners` }).text, /harness/i);
});
