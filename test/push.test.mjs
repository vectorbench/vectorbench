// Notifications on the owner's phone (worker/push.js): turning a device on in
// /dash, the encrypted message each held draft sends it, and the tap that opens
// X's composer. The push services are stood in for; the device is a key pair here.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { seal } from '../worker/apply.js';
import { OWNER_MS } from '../worker/dash.js';
import { b64url, unb64url } from '../worker/push.js';

const SITE = 'https://vectorbench.ai';
const TOKEN = 'bot-token-0123456789abcdef0123456789abcdef';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';
const enc = new TextEncoder();
let copies = 0;

/** A browser's push subscription: its key pair and auth secret, as the device keeps them. */
async function device(endpoint = ENDPOINT) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, raw, auth, json: { endpoint, keys: { p256dh: b64url(raw), auth: b64url(auth) } } };
}

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** What the device reads out of a push body (RFC 8291), done independently of worker/push.js. */
async function decrypt(dev, body) {
  body = new Uint8Array(body);
  const salt = body.slice(0, 16);
  assert.equal(new DataView(body.buffer).getUint32(16), 4096);
  const idlen = body[20];
  const server = body.slice(21, 21 + idlen);
  const sealed = body.slice(21 + idlen);
  const theirs = await crypto.subtle.importKey('raw', server, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, dev.pair.privateKey, 256));
  const ikm = await hkdf(dev.auth, shared, new Uint8Array([...enc.encode('WebPush: info\0'), ...dev.raw, ...server]), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
  assert.equal(plain.at(-1), 2, 'one record, marked last');
  return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
}

/** Checks the VAPID header against the server's public key; returns the token's claims. */
async function vapid(header, publicKey) {
  const [, token, k] = header.match(/^vapid t=([^,]+), k=(\S+)$/);
  assert.equal(k, publicKey);
  const [head, claims, signature] = token.split('.');
  const key = await crypto.subtle.importKey('raw', unb64url(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64url(signature), enc.encode(`${head}.${claims}`)), 'signed with the key it names');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(unb64url(head))), { typ: 'JWT', alg: 'ES256' });
  return JSON.parse(new TextDecoder().decode(unb64url(claims)));
}

async function site(t) {
  const { default: worker } = await import(`../worker/index.js?push=${++copies}`);
  const env = {
    DB: openLocalD1(),
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    SESSION_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com',
    BOT_TOKEN: TOKEN,
  };
  const pushed = [];
  let answer = () => new Response(null, { status: 201 });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = String(url);
    if (address.startsWith('https://fcm.googleapis.com/') || address.startsWith('https://web.push.apple.com/')) {
      pushed.push({ url: address, headers: init.headers, body: init.body });
      return answer(address);
    }
    return new Response('not here', { status: 404 });
  });
  const owner = `vb_owner=${await seal('test-secret', 'owner', { s: '1', e: 'owner@example.com' }, OWNER_MS)}`;
  const call = async (path, { method = 'GET', body, as = 'owner' } = {}) => {
    const headers = { Origin: SITE };
    if (as === 'owner') headers.Cookie = owner;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} });
    return { status: response.status, data: await response.json().catch(() => null), headers: response.headers };
  };
  const tool = async (name, args) => {
    const response = await worker.fetch(
      new Request(`${SITE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }),
      env,
      { waitUntil() {} },
    );
    const { result } = await response.json();
    return JSON.parse(result.content[0].text);
  };
  return { env, call, tool, pushed, answerWith: (fn) => void (answer = fn), worker };
}

test('only the owner can turn notifications on, and only for a real push service', async (t) => {
  const { call } = await site(t);
  const dev = await device();
  assert.equal((await call('/api/dash/push/key', { as: null })).status, 404);
  assert.equal((await call('/api/dash/push/subscribe', { method: 'POST', body: dev.json, as: null })).status, 404);
  const { data } = await call('/api/dash/push/key');
  assert.equal(unb64url(data.key).byteLength, 65);
  assert.equal(data.devices, 0);
  // The same key every time: browsers subscribed with it keep working.
  assert.equal((await call('/api/dash/push/key')).data.key, data.key);
  assert.equal((await call('/api/dash/push/subscribe', { method: 'POST', body: { ...dev.json, endpoint: 'https://evil.example/push' } })).status, 400);
  assert.equal((await call('/api/dash/push/subscribe', { method: 'POST', body: { ...dev.json, keys: { p256dh: 'abc', auth: 'def' } } })).status, 400);
  assert.equal((await call('/api/dash/push/subscribe', { method: 'POST', body: dev.json })).data.devices, 1);
  assert.equal((await call('/api/dash/push/subscribe', { method: 'POST', body: dev.json })).data.devices, 1);
  assert.equal((await call('/api/dash/push/unsubscribe', { method: 'POST', body: { endpoint: ENDPOINT } })).data.devices, 0);
});

test('a test notification arrives encrypted for the device and signed by the site', async (t) => {
  const { call, pushed } = await site(t);
  const dev = await device();
  const { key } = (await call('/api/dash/push/key')).data;
  await call('/api/dash/push/subscribe', { method: 'POST', body: dev.json });
  assert.equal((await call('/api/dash/push/test', { method: 'POST', body: {} })).data.took, 1);
  const [sent] = pushed;
  assert.equal(sent.url, ENDPOINT);
  assert.equal(sent.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(sent.headers.Urgency, 'high');
  const claims = await vapid(sent.headers.Authorization, key);
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:admin@vectorbench.ai');
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600);
  const message = await decrypt(dev, sent.body);
  assert.equal(message.title, 'VectorBench desk');
  assert.equal(message.url, '/dash');
  assert.ok(!new TextDecoder().decode(sent.body).includes('Notifications work'), 'the push service sees no words');
});

test('a held reply goes to every device, and its tap opens X with the reply filled in', async (t) => {
  const { call, tool, pushed, answerWith, worker, env } = await site(t);
  const phone = await device();
  const laptop = await device('https://web.push.apple.com/QGone');
  await call('/api/dash/push/subscribe', { method: 'POST', body: phone.json });
  await call('/api/dash/push/subscribe', { method: 'POST', body: laptop.json });
  // Apple says the laptop's subscription is gone: it is forgotten.
  answerWith((url) => new Response(null, { status: url.includes('apple') ? 410 : 201 }));

  const result = await tool('post', { text: 'The brass holds up even in the close-up.', reply_to_url: 'https://x.com/someone/status/987654321' });
  assert.equal(result.status, 'waiting_for_owner');
  assert.equal(pushed.length, 2);
  const message = await decrypt(phone, pushed.find((p) => p.url === ENDPOINT).body);
  assert.equal(message.title, 'Reply to @someone, for 6 h');
  assert.equal(message.body, 'The brass holds up even in the close-up.');
  assert.equal(pushed.find((p) => p.url === ENDPOINT).headers.TTL, '21600');
  assert.match(message.url, /^https:\/\/vectorbench\.ai\/x\/post\/\S+$/);
  assert.equal((await call('/api/dash/push/key')).data.devices, 1);

  // The tap: X's composer as a reply. The draft is recorded opened; it waits on /dash for Sent.
  const tap = await worker.fetch(new Request(message.url), env, { waitUntil() {} });
  assert.equal(tap.status, 302);
  const to = new URL(tap.headers.get('Location'));
  assert.equal(to.origin + to.pathname, 'https://x.com/intent/post');
  assert.equal(to.searchParams.get('in_reply_to'), '987654321');
  assert.equal(to.searchParams.get('text'), 'The brass holds up even in the close-up.');
  const after = env.DB.sqlite.prepare(`SELECT status, opened_at FROM x_posts WHERE reply_to = '987654321'`).get();
  assert.equal(after.status, 'draft');
  assert.ok(after.opened_at);

  // A push service that is down never stops the draft being kept.
  answerWith(() => {
    throw new Error('network down');
  });
  assert.equal((await tool('post', { text: 'Another one.', reply_to_url: 'https://x.com/someone_else/status/1234' })).status, 'waiting_for_owner');
});

test('the dashboard can register its worker and manifest, and says so in its policy', async (t) => {
  const { call } = await site(t);
  const page = await call('/dash');
  const policy = page.headers.get('Content-Security-Policy');
  assert.match(policy, /worker-src 'self'/);
  assert.match(policy, /manifest-src 'self'/);
});
