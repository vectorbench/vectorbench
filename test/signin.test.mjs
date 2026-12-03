// Signing in with Google or Discord, end to end, with the providers stood
// in for: what applying to be a partner and sending drawings from /partners
// rely on. GET /api/partners/apply says who is signed in.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { pkceChallenge, seal, unseal } from '../worker/apply.js';
import { readEmail } from '../worker/index.js';

const SITE = 'https://vectorbench.ai';
const KEYS = { GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', DISCORD_CLIENT_ID: 'd-id', DISCORD_CLIENT_SECRET: 'd-secret' };

// Who each provider says has signed in, by the code it is handed.
const PEOPLE = {
  'google-ada': { sub: '1081', email: 'Ada@Example.com', email_verified: true, name: 'Ada Lovelace' },
  'google-unverified': { sub: '2002', email: 'maybe@example.com', email_verified: false, name: 'Maybe' },
  'discord-kai': { id: '123456789012345678', username: 'kernel.kai', global_name: 'Kai', discriminator: '0', email: 'kai@example.com', verified: true },
};

let copies = 0;

/** Stands in for Google and Discord for one test; returns what they were asked. */
function providers(t) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/token')) {
      const form = Object.fromEntries(init.body);
      asked.push({ url: target, ...form });
      if (!PEOPLE[form.code]) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: `token-for-${form.code}`, token_type: 'Bearer' });
    }
    const code = init.headers.Authorization.replace('Bearer token-for-', '');
    asked.push({ url: target, code });
    return Response.json(PEOPLE[code]);
  });
  return asked;
}

async function site({ vars = KEYS } = {}) {
  const { default: worker } = await import(`../worker/index.js?signin=${++copies}`);
  const DB = openLocalD1();
  const sent = [];
  const env = { DB, ASSETS: { fetch: async () => new Response('a static page') }, EMAIL: { send: async (message) => sent.push(message) }, ...vars };

  /** One browser, keeping the cookies it is given. */
  function browser() {
    const jar = new Map();
    async function call(path, { method = 'GET', body } = {}) {
      const background = [];
      const request = new Request(SITE + path, {
        method,
        redirect: 'manual',
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json', Origin: SITE } : {}),
          ...(jar.size ? { Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const response = await worker.fetch(request, env, { waitUntil: (job) => background.push(job) });
      await Promise.all(background);
      for (const set of response.headers.getSetCookie()) {
        const [pair] = set.split(';');
        const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
        if (value && !/Max-Age=0/.test(set)) jar.set(name, value);
        else jar.delete(name);
      }
      const text = await response.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {}
      return { status: response.status, headers: response.headers, data };
    }
    const self = {
      jar,
      get: (path) => call(path),
      post: (path, body = {}) => call(path, { method: 'POST', body }),
      /** Goes off to the provider and comes back with `code`, as a real sign-in would. */
      async signIn(provider, code) {
        const start = await call(`/api/auth/${provider}/start`);
        const state = new URL(start.headers.get('Location')).searchParams.get('state');
        return call(`/api/auth/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}`);
      },
    };
    return self;
  }

  const one = (sql, ...params) => DB.sqlite.prepare(sql).get(...params);
  return { worker, env, DB, sent, browser, one };
}

test('a sealed cookie can’t be altered, outlive its time, or stand in for another kind', async () => {
  const sealed = await seal('secret', 'session', { s: '1081' }, 60_000);
  assert.equal((await unseal('secret', 'session', sealed)).s, '1081');
  assert.equal(await unseal('secret', 'oauth', sealed), null, 'a session is not a sign-in in progress');
  assert.equal(await unseal('another secret', 'session', sealed), null);
  assert.equal(await unseal('secret', 'session', sealed, Date.now() + 61_000), null, 'it runs out');
  const [payload, signature] = sealed.split('.');
  const forged = Buffer.from(JSON.stringify({ s: '9999', exp: Date.now() + 60_000 })).toString('base64url');
  assert.equal(await unseal('secret', 'session', `${forged}.${signature}`), null);
  assert.equal(await unseal('secret', 'session', payload), null);
  assert.equal(await unseal('secret', 'session', undefined), null);
});

test('a provider without its keys is not offered, and its sign-in answers 503', async () => {
  const { browser } = await site({ vars: { GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', DISCORD_CLIENT_ID: 'd-id' } });
  const visitor = browser();
  const state = await visitor.get('/api/partners/apply');
  assert.deepEqual(state.data, { providers: { google: true, discord: false }, me: null, application: null });
  assert.equal((await visitor.get('/api/auth/discord/start')).status, 503);
  assert.equal((await visitor.get('/api/auth/google/start')).status, 302);
  assert.equal((await visitor.get('/api/auth/github/start')).status, 404);

  const none = await site({ vars: {} });
  assert.deepEqual((await none.browser().get('/api/partners/apply')).data.providers, { google: false, discord: false });
});

test('starting a sign-in sends the browser to the provider with a state and a PKCE challenge it keeps the answers to', async () => {
  const { browser, env } = await site();
  const visitor = browser();
  for (const [provider, host] of [['google', 'accounts.google.com'], ['discord', 'discord.com']]) {
    const start = await visitor.get(`/api/auth/${provider}/start`);
    assert.equal(start.status, 302);
    const to = new URL(start.headers.get('Location'));
    assert.equal(to.hostname, host);
    assert.equal(to.searchParams.get('client_id'), env[`${provider.toUpperCase()}_CLIENT_ID`]);
    assert.equal(to.searchParams.get('redirect_uri'), `${SITE}/api/auth/${provider}/callback`);
    assert.equal(to.searchParams.get('response_type'), 'code');
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
    assert.match(to.searchParams.get('scope'), /email/);

    const [cookie] = start.headers.getSetCookie();
    assert.match(cookie, /^vb_oauth=[^;]+; Path=\/api\/auth\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    const kept = JSON.parse(Buffer.from(visitor.jar.get('vb_oauth').split('.')[0], 'base64url'));
    assert.equal(kept.s, to.searchParams.get('state'));
    assert.equal(await pkceChallenge(kept.v), to.searchParams.get('code_challenge'));
    assert.ok(!start.headers.get('Location').includes(kept.v), 'the verifier stays in the cookie');
  }
});

test('a callback whose state isn’t this browser’s is turned away without asking the provider', async (t) => {
  const asked = providers(t);
  const { browser } = await site();
  const failed = (response) => {
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), '/partners#signin-failed');
  };

  const visitor = browser();
  await visitor.get('/api/auth/google/start');
  failed(await visitor.get('/api/auth/google/callback?code=google-ada&state=not-the-one-we-sent'));
  assert.equal(visitor.jar.has('vb_session'), false);
  assert.equal(visitor.jar.has('vb_oauth'), false, 'a state is good for one try');

  // No sign-in begun in this browser at all: someone else's link.
  const stranger = browser();
  const other = browser();
  const start = await other.get('/api/auth/google/start');
  const state = new URL(start.headers.get('Location')).searchParams.get('state');
  failed(await stranger.get(`/api/auth/google/callback?code=google-ada&state=${state}`));

  // Begun with one provider, finished at the other's address.
  const mixed = browser();
  const begun = await mixed.get('/api/auth/google/start');
  failed(await mixed.get(`/api/auth/discord/callback?code=discord-kai&state=${new URL(begun.headers.get('Location')).searchParams.get('state')}`));

  // The visitor said no at the provider.
  const shy = browser();
  const asking = await shy.get('/api/auth/discord/start');
  failed(await shy.get(`/api/auth/discord/callback?error=access_denied&state=${new URL(asking.headers.get('Location')).searchParams.get('state')}`));

  assert.deepEqual(asked, [], 'no code was traded');
  assert.equal((await stranger.get('/api/partners/apply')).data.me, null);
});

test('a provider that refuses the code leaves the visitor signed out, with nothing of its answer shown', async (t) => {
  providers(t);
  t.mock.method(console, 'error', () => {});
  const { browser } = await site();
  const visitor = browser();
  const back = await visitor.signIn('google', 'a-code-google-never-issued');
  assert.equal(back.headers.get('Location'), '/partners#signin-failed');
  assert.equal(visitor.jar.has('vb_session'), false);
});

test('a finished Google sign-in is a session cookie saying who signed in', async (t) => {
  const asked = providers(t);
  const { browser, one } = await site();
  const visitor = browser();
  const back = await visitor.signIn('google', 'google-ada');
  assert.equal(back.status, 302);
  // Back to /partners, unless the sign-in was begun with somewhere else to return to.
  assert.equal(back.headers.get('Location'), '/partners');
  const session = back.headers.getSetCookie().find((cookie) => cookie.startsWith('vb_session='));
  assert.match(session, /; Path=\/api\/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$/);

  const [token, userinfo] = asked;
  assert.equal(token.url, 'https://oauth2.googleapis.com/token');
  assert.equal(token.client_secret, 'g-secret');
  assert.equal(token.redirect_uri, `${SITE}/api/auth/google/callback`);
  assert.equal(token.grant_type, 'authorization_code');
  assert.ok(token.code_verifier.length >= 43);
  assert.equal(userinfo.url, 'https://openidconnect.googleapis.com/v1/userinfo');

  const state = await visitor.get('/api/partners/apply');
  assert.deepEqual(state.data.me, { provider: 'google', name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true, discordHandle: null });
  assert.equal(one(`SELECT COUNT(*) AS n FROM partners`).n, 0, 'signing in stores nothing');
  assert.ok(!visitor.jar.get('vb_session').includes('token-for'), 'the provider’s token is not kept');

  // Signing out forgets it.
  assert.equal((await visitor.post('/api/auth/signout')).status, 200);
  assert.equal((await visitor.get('/api/partners/apply')).data.me, null);
});

test('a finished Discord sign-in carries the Discord username', async (t) => {
  const asked = providers(t);
  const { browser } = await site();
  const visitor = browser();
  assert.equal((await visitor.signIn('discord', 'discord-kai')).headers.get('Location'), '/partners');
  assert.equal(asked[0].url, 'https://discord.com/api/oauth2/token');
  assert.equal(asked[0].client_id, 'd-id');
  assert.equal(asked[1].url, 'https://discord.com/api/users/@me');
  assert.deepEqual((await visitor.get('/api/partners/apply')).data.me, { provider: 'discord', name: 'Kai', email: 'kai@example.com', emailVerified: true, discordHandle: 'kernel.kai' });
});

test('a session cookie that was changed, or signed elsewhere, signs nobody in', async (t) => {
  providers(t);
  const { browser } = await site();
  const visitor = browser();
  await visitor.signIn('google', 'google-ada');
  const [, signature] = visitor.jar.get('vb_session').split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'google', s: '2002', exp: Date.now() + 60_000 })).toString('base64url');
  visitor.jar.set('vb_session', `${forged}.${signature}`);
  assert.equal((await visitor.get('/api/partners/apply')).data.me, null);
  assert.equal((await visitor.get('/api/partners/me')).status, 401);

  // The cookie for a sign-in in progress is not a session.
  const sneaky = browser();
  await sneaky.get('/api/auth/google/start');
  sneaky.jar.set('vb_session', sneaky.jar.get('vb_oauth'));
  assert.equal((await sneaky.get('/api/partners/apply')).data.me, null);
});

test('signing in is under the tighter edge limit; asking who is signed in is not', async (t) => {
  providers(t);
  const shut = { limit: async () => ({ success: false }) };
  const { browser } = await site({ vars: { ...KEYS, CHECK_LIMIT: shut } });
  const visitor = browser();
  assert.equal((await visitor.get('/api/auth/google/start')).status, 429);
  assert.equal((await visitor.get('/api/auth/discord/callback?code=x&state=y')).status, 429);
  assert.equal((await visitor.get('/api/partners/apply')).status, 200);
});

test('the sign-in comes back to the page it was begun on, and only to one of ours', async (t) => {
  providers(t);
  const { browser } = await site();
  for (const [wanted, landed] of [['/partners', '/partners'], ['/dash', '/dash'], ['https://example.com/', '/partners'], ['//example.com', '/partners']]) {
    const visitor = browser();
    const start = await visitor.get(`/api/auth/google/start?return=${encodeURIComponent(wanted)}`);
    const state = new URL(start.headers.get('Location')).searchParams.get('state');
    const back = await visitor.get(`/api/auth/google/callback?code=google-ada&state=${encodeURIComponent(state)}`);
    assert.equal(back.headers.get('Location'), landed, wanted);
  }
});

test('the applications and invite codes of /apply, and the Launch pad, are gone', async (t) => {
  providers(t);
  const { browser, one } = await site();
  const visitor = browser();
  // Signed in, so a route that is still there would answer something other than a 404.
  await visitor.signIn('google', 'google-ada');
  const gone = [
    ['GET', '/api/apply'], ['POST', '/api/apply'], ['POST', '/api/apply/code'],
    ['POST', '/api/launch/unlock'], ['POST', '/api/launch/contact'], ['POST', '/api/launch/permits'],
    // The Launch pad: its runs, its private drawings, the paste form, and who is signed in for them.
    ['POST', '/api/launch/runs'], ['GET', '/api/launch/mine'], ['POST', '/api/launch/permit'],
    ['POST', '/api/submissions'], ['GET', '/api/submit-options'], ['GET', '/api/me'],
  ];
  for (const [method, path] of gone) {
    const answer = method === 'GET' ? await visitor.get(path) : await visitor.post(path, { prompt: 'fox', modelName: 'lab/x', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    assert.equal(answer.status, 404, `${method} ${path}`);
    assert.equal(answer.data.error, 'No such endpoint.', `${method} ${path}`);
  }
  assert.equal(one(`SELECT COUNT(*) AS n FROM entries`).n + one(`SELECT COUNT(*) AS n FROM launches`).n + one(`SELECT COUNT(*) AS n FROM submitters`).n, 0, 'nothing was kept');
});

test('an address from a sign-in is kept in lower case, and anything that isn’t one is not kept', () => {
  assert.equal(readEmail('  Bea.Bezier+vb@Example.CO.uk '), 'bea.bezier+vb@example.co.uk');
  for (const bad of ['', 'bea', 'bea@localhost', 'bea @example.com', 'a@b.c, d@e.f', '<bea@example.com>', null, undefined]) assert.equal(readEmail(bad), null, String(bad));
});
