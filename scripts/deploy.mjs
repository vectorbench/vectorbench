// Ships the site: tests, build, database migrations, the Worker, then a
// check that the live site still answers.
//
//   npm run deploy            production (vectorbench.ai)
//   npm run deploy:staging    the staging copy (staging.vectorbench.ai)
//
// Before a production deploy that changes the database it takes a backup
// (scripts/backup.mjs) and stops if the backup fails. It always prints the
// version that was live beforehand, which is what to roll back to:
//   npx wrangler rollback <version-id>
// After a production deploy it also tells IndexNow which pages there are, so
// search engines look again. That can't fail the deploy.
// More in RUNBOOK.md.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASES, backup } from './backup.mjs';
import { ROOT, databaseFor, fail, query, seconds, wrangler } from './ops.mjs';
import config from '../site.config.mjs';

const env = process.argv.includes('--env') ? process.argv[process.argv.indexOf('--env') + 1] : null;
if (env && env !== 'staging') fail(`There is no ${env} environment. Use --env staging, or nothing for production.`);
// Named even for production (the empty name), so Wrangler never has to guess.
const envArgs = ['--env', env ?? ''];
const target = databaseFor(env);
const site = `https://${target.host}`;
const started = Date.now();

const step = (title) => console.log(`\n── ${title}`);
const show = (command, args) => execFileSync(command, args, { cwd: ROOT, stdio: 'inherit' });

step('Tests and build');
show('npm', ['test', '--silent']);
show('node', ['scripts/build.mjs']);

step(`Migrations for ${target.name}`);
let applied = [];
try {
  applied = query('DB', `SELECT name FROM d1_migrations`, { env }).map((r) => r.name);
} catch (error) {
  // A database nothing has been applied to yet has no such table.
  if (!/no such table/i.test(error.message)) throw error;
}
const pending = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql') && !applied.includes(f)).sort();
if (!pending.length) console.log('None to apply.');
else {
  console.log(`To apply: ${pending.join(', ')}`);
  if (!env) {
    step('Backup first');
    try {
      backup(DATABASES.find((db) => db.name === target.name));
    } catch (error) {
      fail(`The backup failed, so nothing was migrated or deployed.\n${error.message}`);
    }
  }
}

// What is live now is what a rollback goes back to.
let previous = null;
try {
  const deployments = JSON.parse(wrangler(['deployments', 'list', '--json', ...envArgs]));
  previous = deployments.sort((a, b) => a.created_on.localeCompare(b.created_on)).at(-1)?.versions?.[0]?.version_id ?? null;
} catch {
  // First deploy of this environment: nothing to go back to.
}

if (pending.length) show('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote', ...envArgs]);

step(`Deploy to ${target.host}`);
show('npx', ['wrangler', 'deploy', ...envArgs]);

const rollback = previous ? `npx wrangler rollback ${previous}${env ? ` --env ${env}` : ''}` : null;
mkdirSync(join(ROOT, '.cache'), { recursive: true });
writeFileSync(
  join(ROOT, `.cache/last-deploy${env ? `-${env}` : ''}.json`),
  JSON.stringify({ at: new Date().toISOString(), site, previousVersion: previous, rollback, migrations: pending }, null, 2) + '\n',
);

step('Smoke test');
const checks = [
  ['/', (r, text) => r.status === 200 && text.includes('VectorBench')],
  ['/arena', (r, text) => r.status === 200 && text.includes('Battle Room')],
  ['/api/leaderboard', (r, text) => r.status === 200 && (JSON.parse(text).locked === true || Array.isArray(JSON.parse(text).models))],
  ['/api/sources', (r, text) => r.status === 200 && Array.isArray(JSON.parse(text).contributors)],
  ['/api/matchup', (r, text) => r.status === 200 && 'matchup' in JSON.parse(text)],
];
async function smoke() {
  const failures = [];
  for (const [path, ok] of checks) {
    try {
      const response = await fetch(site + path, { headers: { 'Cache-Control': 'no-cache' } });
      const text = await response.text();
      if (!ok(response, text)) failures.push(`${path} → ${response.status}`);
    } catch (error) {
      failures.push(`${path} → ${error.message}`);
    }
  }
  return failures;
}
// A new custom domain or a slow edge can take a moment; three tries.
let failures = [];
for (let attempt = 1; attempt <= 3; attempt++) {
  failures = await smoke();
  if (!failures.length) break;
  await new Promise((resolve) => setTimeout(resolve, 5000 * attempt));
}

if (failures.length) {
  console.error(`\n${site} is NOT healthy after this deploy:\n  ${failures.join('\n  ')}`);
  if (rollback) {
    console.error(`\nTo put back the version that was live before:\n  ${rollback}`);
    if (pending.length) console.error(`That version predates ${pending.join(', ')}. If it can't run on the migrated database, see RUNBOOK.md.`);
  }
  process.exit(1);
}
console.log(`${site} answers on all ${checks.length} checks. Shipped in ${seconds(started)}.`);
if (rollback) console.log(`Rollback, if it's needed: ${rollback}`);

// Production only: staging isn't for search engines. Whatever happens here,
// the deploy above has shipped and stays shipped.
if (!env && config.indexNow) {
  step('IndexNow');
  try {
    const sitemap = await fetch(`${site}/sitemap.xml`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
    if (!sitemap.ok) throw new Error(`/sitemap.xml → ${sitemap.status}`);
    const unescape = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]);
    // IndexNow takes up to 10,000 addresses at a time.
    const urlList = [...(await sitemap.text()).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => unescape(m[1])).slice(0, 10000);
    if (!urlList.length) throw new Error('the sitemap lists no pages');
    const response = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: target.host, key: config.indexNow, keyLocation: `${site}/${config.indexNow}.txt`, urlList }),
      signal: AbortSignal.timeout(15000),
    });
    // 200 and 202 both mean the addresses were taken.
    console.log(`Sent ${urlList.length} ${urlList.length === 1 ? 'address' : 'addresses'} from the sitemap: ${response.status} ${response.statusText}`.trimEnd());
    if (!response.ok) console.warn(`IndexNow didn't take them. Nothing else is affected; the next deploy tries again.`);
  } catch (error) {
    console.warn(`IndexNow wasn't told: ${error.message}. Nothing else is affected; the next deploy tries again.`);
  }
}
