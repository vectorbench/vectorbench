// Swap the models tracker's keys (worker/track-models.js) for ones that can only list models.
//
//   npm run track:keys              a one-time local page with a field per provider
//   npm run track:keys -- --tunnel  the same behind a quick tunnel, to do it from a phone
//
// The tracker only ever calls each provider's models list. This page takes a new key per
// provider, checks that it lists models, checks that it can NOT generate (it asks for a model
// that doesn't exist, which costs nothing: a key that may generate is told "no such model", a
// list-only key is refused outright), and pipes it into `wrangler secret put` on stdin. A key is
// never printed, logged or written to disk. The page exits when every provider is done, or
// after two hours.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const tunnel = process.argv.includes('--tunnel');
const wait = () => AbortSignal.timeout(15000);
const chat = JSON.stringify({ model: 'none-such-model-0', messages: [{ role: 'user', content: 'x' }], max_tokens: 1 });
const json = { 'Content-Type': 'application/json' };

const PROVIDERS = [
  {
    slug: 'openai',
    name: 'OpenAI',
    secret: 'TRACK_OPENAI_KEY',
    where: 'https://platform.openai.com/api-keys',
    steps: ['Create new secret key, named e.g. vectorbench-tracker.', 'Permissions: Restricted. Set Models (List models) to Read and leave everything else on None.', 'Create, copy the key, paste it here.'],
    list: (v) => fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${v}` }, signal: wait() }),
    probe: (v) => fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { ...json, Authorization: `Bearer ${v}` }, body: chat, signal: wait() }),
  },
  {
    slug: 'xai',
    name: 'xAI',
    secret: 'TRACK_XAI_KEY',
    where: 'https://console.x.ai',
    steps: ['API Keys, Create API key, named e.g. vectorbench-tracker.', 'Restrict its access: allow only the "models" endpoint, and no model. (If listing fails here with that alone, allow all models too but still only that endpoint.)', 'Create, copy the key, paste it here.'],
    list: (v) => fetch('https://api.x.ai/v1/models', { headers: { Authorization: `Bearer ${v}` }, signal: wait() }),
    probe: (v) => fetch('https://api.x.ai/v1/chat/completions', { method: 'POST', headers: { ...json, Authorization: `Bearer ${v}` }, body: chat, signal: wait() }),
  },
  {
    slug: 'gemini',
    name: 'Google Gemini',
    secret: 'TRACK_GEMINI_KEY',
    where: 'https://aistudio.google.com/apikey',
    steps: ['Google has no list-only key. The safe form is a key that cannot spend: Create API key in a NEW project (one with no billing account).', 'On the key, add the restriction "Gemini API only".', 'Copy it, paste it here and tick "store anyway".'],
    list: (v) => fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': v }, signal: wait() }),
    probe: (v) => fetch('https://generativelanguage.googleapis.com/v1beta/models/none-such-model-0:generateContent', { method: 'POST', headers: { ...json, 'x-goog-api-key': v }, body: JSON.stringify({ contents: [{ parts: [{ text: 'x' }] }] }), signal: wait() }),
  },
];

/** 'narrow' when the key is refused a generation, 'broad' when only the made-up model stopped it. */
export const verdict = (status) => (status === 401 || status === 403 ? 'narrow' : status === 404 ? 'broad' : 'unknown');

const token = randomBytes(24).toString('hex');
const done = new Map();
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const shell = (body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Tracker keys</title>
<body style="font:16px/1.45 system-ui;max-width:36rem;margin:2rem auto;padding:0 1rem;background:#111;color:#eee"><style>a{color:#8cf}input[type=password]{width:100%;font:inherit;padding:.6rem;box-sizing:border-box}button{font:inherit;padding:.5rem 1.1rem}section{border-top:1px solid #444;padding:1rem 0}</style>${body}</body>`;
const page = (note = '') =>
  shell(`<h1 style="font-size:1.3rem">Keys that can only list models</h1>
${note ? `<p style="background:#333;padding:.7rem">${note}</p>` : ''}
<p>One section per provider, in any order. Each key is checked, set on the Worker and never shown or saved anywhere else. Storing a new key replaces the one the Worker holds; delete the old key at the provider afterwards if nothing else uses it.</p>
${PROVIDERS.map((p) =>
    done.has(p.slug)
      ? `<section><h2 style="font-size:1.1rem">${p.name}: done</h2><p>${esc(done.get(p.slug))}</p></section>`
      : `<section><h2 style="font-size:1.1rem">${p.name}</h2><p>Open <a href="${p.where}" target="_blank" rel="noreferrer">${esc(p.where.replace('https://', ''))}</a>.</p><ol>${p.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
<form method="post"><input type="hidden" name="provider" value="${p.slug}"><input name="value" type="password" autocomplete="off" required>
<p><label><input type="checkbox" name="anyway" value="1"> store anyway if the key can do more than list models</label></p><p><button>Check and store</button></p></form></section>`,
  ).join('')}`);

const put = (secret, value) =>
  new Promise((done) => {
    const child = spawn('npx', ['wrangler', 'secret', 'put', secret], { cwd: ROOT, stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.end(value);
    child.on('close', (code) => done(code === 0));
  });

const server = createServer(async (req, res) => {
  const send = (status, html) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end(html);
  if (req.url !== `/${token}`) return send(404, shell('Not found.'));
  if (req.method === 'GET') return send(200, page());
  if (req.method !== 'POST') return send(405, shell('No.'));
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8000) return send(413, shell('Too long.'));
  }
  const fields = new URLSearchParams(body);
  const provider = PROVIDERS.find((p) => p.slug === fields.get('provider'));
  const value = (fields.get('value') ?? '').trim();
  if (!provider || done.has(provider.slug)) return send(400, page('That provider is already done.'));
  if (value.length < 8 || /\s/.test(value)) return send(400, page(`${provider.name}: that does not look like a key.`));
  let models;
  let reach;
  try {
    const listed = await provider.list(value);
    if (!listed.ok) return send(400, page(`${provider.name} refused to list models with that key (HTTP ${listed.status}). Nothing was stored. If the key is restricted, it needs read access to the models list.`));
    const data = await listed.json().catch(() => ({}));
    models = (data.data ?? data.models)?.length ?? '?';
    reach = verdict((await provider.probe(value)).status);
  } catch {
    return send(502, page(`Could not reach ${provider.name} to check the key. Nothing was stored. Try again.`));
  }
  if (reach !== 'narrow' && fields.get('anyway') !== '1') {
    return send(409, page(`${provider.name}: that key lists ${models} models, but it ${reach === 'broad' ? 'can also generate' : 'could not be confirmed as list-only'}. Nothing was stored. Narrow it as the steps say, or tick "store anyway" and paste it again.`));
  }
  if (!(await put(provider.secret, value))) return send(500, page(`${provider.name}: the key passed, but storing it failed. Nothing changed.`));
  const outcome = `${provider.secret} stored: lists ${models} models, ${reach === 'narrow' ? 'and is refused a generation' : reach === 'broad' ? 'and CAN generate (stored anyway)' : 'generation check inconclusive (stored anyway)'}.`;
  done.set(provider.slug, outcome);
  console.log(outcome);
  send(200, page(outcome));
  if (done.size === PROVIDERS.length) setTimeout(() => process.exit(0), 500);
});

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(0, '127.0.0.1', () => {
    const local = `http://127.0.0.1:${server.address().port}`;
    console.log(`${local}/${token}`);
    if (!tunnel) return;
    // The tunnel's address is public, so the path is the only thing guarding the page: share the whole link, once.
    const run = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', local], { stdio: ['ignore', 'ignore', 'pipe'] });
    let seen = false;
    run.stderr.on('data', (chunk) => {
      const host = !seen && String(chunk).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (!host) return;
      seen = true;
      console.log(`${host[0]}/${token}`);
    });
    run.on('close', (code) => !seen && console.error(`cloudflared gave no address (code ${code}); quick tunnels are rate-limited, try again in a few minutes`));
    process.on('exit', () => run.kill());
  });
  setTimeout(() => {
    console.log(`expired with ${done.size} of ${PROVIDERS.length} stored`);
    process.exit(done.size ? 0 : 2);
  }, 120 * 60 * 1000);
}
