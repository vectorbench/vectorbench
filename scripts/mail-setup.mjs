// Sets up Cloudflare Email Routing for vectorbench.ai, idempotently:
//   1. turns Email Routing on for the zone (Cloudflare adds its MX/SPF records)
//   2. registers FORWARD_TO as a destination address (Cloudflare emails it a
//      verification link once; forwarding starts after it is clicked)
//   3. routes each address in ADDRESSES to the vectorbench-mail Worker
//
// Uses Wrangler's current login (`wrangler auth token`); the token is never
// printed. Run with `npm run mail:setup`.

import { execFileSync } from 'node:child_process';

const ZONE = 'vectorbench.ai';
const ACCOUNT = 'cb8514eb0aef12522c8f46ebc8b6262c';
const WORKER = 'vectorbench-mail';
// news@ is subscribed to the labs' newsletters: the news tracker reads them from the mailbox (worker/track-news.js).
const ADDRESSES = ['admin@vectorbench.ai', 'hello@vectorbench.ai', 'sponsors@vectorbench.ai', 'news@vectorbench.ai'];
const FORWARD_TO = 'you@example.com';

const token = execFileSync('wrangler', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  .split('\n')
  .map((line) => line.trim())
  .find((line) => /^[A-Za-z0-9_.-]{20,}$/.test(line));
if (!token) throw new Error('No Wrangler token. Run `wrangler login` first.');

async function api(method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  if (!json.success) {
    const errors = (json.errors ?? []).map((e) => `${e.code}: ${e.message}`).join('; ');
    throw new Error(`${method} ${path} → ${response.status} ${errors}`);
  }
  return json.result;
}

const [zone] = await api('GET', `/zones?name=${ZONE}&account.id=${ACCOUNT}`);
if (!zone) throw new Error(`Zone ${ZONE} not found in account ${ACCOUNT}`);

// 1. Email Routing on, with its DNS records.
let settings = await api('GET', `/zones/${zone.id}/email/routing`);
if (!settings.enabled) {
  // No body: the apex. (`name` is only for enabling a subdomain.)
  settings = await api('POST', `/zones/${zone.id}/email/routing/dns`);
}
console.log(`email routing: enabled=${settings.enabled} status=${settings.status}`);

// 2. Forwarding destination.
const destinations = await api('GET', `/accounts/${ACCOUNT}/email/routing/addresses?per_page=50`);
let destination = destinations.find((d) => d.email.toLowerCase() === FORWARD_TO);
if (!destination) {
  destination = await api('POST', `/accounts/${ACCOUNT}/email/routing/addresses`, { email: FORWARD_TO });
  console.log(`destination ${FORWARD_TO}: verification email sent`);
}
console.log(`destination ${FORWARD_TO}: ${destination.verified ? `verified ${destination.verified}` : 'waiting for verification click'}`);

// 3. One rule per address, all to the mail Worker.
const rules = await api('GET', `/zones/${zone.id}/email/routing/rules?per_page=50`);
for (const address of ADDRESSES) {
  const rule = {
    name: `${address} → ${WORKER}`,
    enabled: true,
    priority: 0,
    matchers: [{ type: 'literal', field: 'to', value: address }],
    actions: [{ type: 'worker', value: [WORKER] }],
  };
  const existing = rules.find((r) => r.matchers?.some((m) => m.type === 'literal' && m.value === address));
  if (existing) await api('PUT', `/zones/${zone.id}/email/routing/rules/${existing.id ?? existing.tag}`, rule);
  else await api('POST', `/zones/${zone.id}/email/routing/rules`, rule);
  console.log(`rule: ${address} → worker ${WORKER}`);
}

const records = await api('GET', `/zones/${zone.id}/email/routing/dns`);
const list = Array.isArray(records) ? records : (records?.records ?? []);
for (const r of list) console.log(`dns: ${r.type} ${r.name} ${r.content}${r.priority != null ? ` (priority ${r.priority})` : ''}`);
