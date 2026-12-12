// Set one Worker secret without the value passing through a chat, a shell history or a file.
//
//   npm run secret:drop -- TRACK_ANTHROPIC_KEY            the site's Worker
//   npm run secret:drop -- SOME_KEY --dir workers/mail    another Worker's folder
//   npm run secret:drop -- SOME_KEY --tunnel              also open a quick tunnel, to paste from a phone
//
// It serves a one-time page on 127.0.0.1 at an unguessable path. The value typed there is checked
// (a provider key is tried against the provider's free models list), piped into `wrangler secret put`
// on stdin, and the page exits. Nothing is logged but the outcome. It gives up after two hours.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at < 0 ? null : args.splice(at, 2)[1] ?? '';
};
const dir = resolve(flag('--dir') ?? '.');
const tunnel = args.includes('--tunnel') && args.splice(args.indexOf('--tunnel'), 1);
const NAME = args[0];
if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(NAME ?? '')) {
  console.error('Usage: npm run secret:drop -- NAME [--dir workers/<name>] [--tunnel]');
  process.exit(64);
}

/** Free calls that prove a provider key works. A name that matches none is only checked for length. */
const CHECKS = [
  [/ANTHROPIC/, (v) => fetch('https://api.anthropic.com/v1/models?limit=1000', { headers: { 'x-api-key': v, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15000) })],
  [/OPENAI/, (v) => fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${v}` }, signal: AbortSignal.timeout(15000) })],
  [/XAI/, (v) => fetch('https://api.x.ai/v1/models', { headers: { Authorization: `Bearer ${v}` }, signal: AbortSignal.timeout(15000) })],
  [/GEMINI/, (v) => fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': v }, signal: AbortSignal.timeout(15000) })],
];
const check = CHECKS.find(([name]) => name.test(NAME))?.[1];

const token = randomBytes(24).toString('hex');
const page = (body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Secret</title>
<body style="font:16px system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem;background:#111;color:#eee">${body}</body>`;
const form = page(`<h1 style="font-size:1.3rem">${NAME}</h1>
<p>Paste the value below. It is sent once, set as the Worker secret <code>${NAME}</code>, and this page then stops working. It is not shown to anyone or saved anywhere else.</p>
<form method="post"><input name="value" type="password" autocomplete="off" required style="width:100%;font:inherit;padding:.6rem;box-sizing:border-box">
<p><button style="font:inherit;padding:.6rem 1.2rem">Store</button></p></form>`);

let used = false;
const server = createServer(async (req, res) => {
  const send = (status, html) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).end(html);
  if (req.url !== `/${token}`) return send(404, page('Not found.'));
  if (used) return send(410, page('This page has already been used.'));
  if (req.method === 'GET') return send(200, form);
  if (req.method !== 'POST') return send(405, page('No.'));
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 8000) return send(413, page('Too long.'));
  }
  const value = (new URLSearchParams(body).get('value') ?? '').trim();
  if (value.length < 8 || /\s/.test(value)) return send(400, page('That does not look like a key. Go back and try again.'));
  let proof = 'not checked';
  if (check) {
    try {
      const answer = await check(value);
      if (!answer.ok) return send(400, page(`The provider refused that key (HTTP ${answer.status}). Nothing was stored. Go back and try again.`));
      const listed = await answer.json().catch(() => ({}));
      proof = `the key lists ${(listed.data ?? listed.models)?.length ?? '?'} models`;
    } catch {
      return send(502, page('Could not reach the provider to check the key. Nothing was stored. Try again.'));
    }
  }
  used = true;
  const put = spawn('npx', ['wrangler', 'secret', 'put', NAME], { cwd: dir, stdio: ['pipe', 'ignore', 'ignore'] });
  put.stdin.end(value);
  put.on('close', (code) => {
    console.log(code === 0 ? `stored ${NAME}; ${proof}` : `wrangler failed with code ${code}`);
    send(code === 0 ? 200 : 500, page(code === 0 ? `Stored (${proof}). You can close this page.` : 'The value was accepted but storing it failed.'));
    setTimeout(() => process.exit(code === 0 ? 0 : 1), 500);
  });
});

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
  console.log('expired unused');
  process.exit(2);
}, 120 * 60 * 1000);
