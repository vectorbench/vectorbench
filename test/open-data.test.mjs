// The "Add it to the open dataset" tick (migrations/0022_open_data.sql): kept
// with a partner's drawing only for a plain yes. worker/index.js against a
// database built from the real migrations. The rest of the partner flow is
// covered in test/partners.test.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { SESSION_MS, seal } from '../worker/apply.js';

const SITE = 'https://vectorbench.ai';
const PROMPTS = ['fox', 'clock', 'tower', 'kite', 'moth'];
const svg = (label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${label}</title><rect width="10" height="10"/></svg>`;

let copies = 0;

/**
 * A Worker with a few prompts, one of them drawn by three models, and a
 * browser signed in as a partner we have approved.
 */
async function site() {
  const { default: worker } = await import(`../worker/index.js?open-data=${++copies}`);
  const DB = openLocalD1();
  const at = new Date().toISOString();
  for (const prompt of PROMPTS) DB.sqlite.prepare(`INSERT INTO prompts (id, text, created_at) VALUES (?, ?, ?)`).run(prompt, `A ${prompt}`, at);
  for (const model of ['alpha', 'bravo', 'charlie']) {
    DB.sqlite.prepare(`INSERT INTO models (id, name, provider, created_at) VALUES (?, ?, 'Lab', ?)`).run(model, model, at);
    DB.sqlite
      .prepare(`INSERT INTO entries (id, prompt_id, model_id, svg, svg_hash, status, source, created_at) VALUES (?, 'fox', ?, ?, ?, 'live', 'house', ?)`)
      .run(`fox-${model}`, model, svg(model), `hash-${model}`, at);
  }
  DB.sqlite
    .prepare(
      `INSERT INTO partners (id, provider, subject, credit_platform, credit_handle, setup, status, created_at, updated_at)
       VALUES ('ada', 'google', 'g-ada', 'x', 'ada_draws', 'how', 'approved', ?, ?)`,
    )
    .run(at, at);
  const secret = 'test-session-secret';
  DB.sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('session_secret', ?)`).run(secret);
  const cookie = `vb_session=${await seal(secret, 'session', { p: 'google', s: 'g-ada', e: 'ada@example.com', v: 1, n: 'Ada', d: null }, SESSION_MS)}`;

  const env = { DB, ASSETS: { fetch: async () => new Response('a page') }, EMAIL: { send: async () => {} } };
  async function post(path, body) {
    const jobs = [];
    const request = new Request(SITE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: SITE, Cookie: cookie }, body: JSON.stringify(body) });
    const response = await worker.fetch(request, env, { waitUntil: (job) => jobs.push(job) });
    await Promise.all(jobs);
    return { status: response.status, data: await response.json() };
  }
  const entry = (label) => DB.sqlite.prepare(`SELECT dataset_ok, source, partner_id FROM entries WHERE svg = ?`).get(svg(label));
  return { post, entry, DB };
}

test('our own drawings and everything sent before the tick existed carry no answer', async () => {
  const { DB } = await site();
  assert.deepEqual(DB.sqlite.prepare(`SELECT DISTINCT dataset_ok FROM entries`).all().map((row) => row.dataset_ok), [0]);
});

test('a partner’s drawing goes in the open dataset only for a plain yes', async () => {
  const { post, entry } = await site();
  // One drawing per prompt: the first answer for a prompt and a model stands.
  const labels = ['ticked', 'unticked', 'left out', 'a string', 'a one'];
  const send = (label, extra) => post('/api/partners/drawings', { model: 'alpha', prompt: PROMPTS[labels.indexOf(label)], svg: svg(label), ...extra });

  assert.equal((await send('ticked', { openData: true })).status, 201);
  assert.equal((await send('unticked', { openData: false })).status, 201);
  assert.equal((await send('left out')).status, 201);
  // Only `true` is a yes: nothing a script might send by accident counts.
  assert.equal((await send('a string', { openData: 'true' })).status, 201);
  assert.equal((await send('a one', { openData: 1 })).status, 201);

  assert.deepEqual({ ...entry('ticked') }, { dataset_ok: 1, source: 'community', partner_id: 'ada' });
  for (const label of labels.slice(1)) assert.equal(entry(label).dataset_ok, 0, label);
});
