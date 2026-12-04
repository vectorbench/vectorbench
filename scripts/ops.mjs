// Shared by the scripts that operate the live site: backup.mjs, restore.mjs
// and deploy.mjs. Everything goes through Wrangler, with whichever login it
// has (your own on a laptop, CLOUDFLARE_API_TOKEN in CI).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const BACKUPS = join(ROOT, '.cache/backups');
export const BUCKET = 'vectorbench-backups';

// The pinned Wrangler in node_modules when it is installed, else the one on PATH.
const LOCAL_WRANGLER = join(ROOT, 'node_modules/.bin/wrangler');
const WRANGLER = existsSync(LOCAL_WRANGLER) ? LOCAL_WRANGLER : 'wrangler';

export function fail(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

/** Runs Wrangler and returns what it printed; throws with its output on failure. */
export function wrangler(args, { cwd = ROOT } = {}) {
  try {
    return execFileSync(WRANGLER, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`wrangler ${args.join(' ')}\n${error.stderr || ''}${error.stdout || ''}`.trim());
  }
}

/** Rows from one statement against a remote database. */
export function query(database, sql, { cwd = ROOT, env } = {}) {
  const out = wrangler(['d1', 'execute', database, '--remote', '--json', ...(env ? ['--env', env] : []), '--command', sql], { cwd });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

/** wrangler.jsonc as an object: JSON with comments and trailing commas removed. */
export function readConfig(file = join(ROOT, 'wrangler.jsonc')) {
  const text = readFileSync(file, 'utf8');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The D1 database behind the DB binding, in production or a named environment. */
export function databaseFor(env) {
  const config = readConfig();
  const scope = env ? config.env?.[env] : config;
  const db = scope?.d1_databases?.find((d) => d.binding === 'DB');
  if (!db) fail(`wrangler.jsonc has no DB binding${env ? ` in the ${env} environment` : ''}.`);
  return { id: db.database_id, name: db.database_name, host: (scope.routes ?? [])[0]?.pattern };
}

// `wrangler d1 migrations` doesn't read account_id from the config; on a
// fresh checkout, with a login that can see several accounts, it stops and
// asks. Naming the account here keeps every command on the right one.
process.env.CLOUDFLARE_ACCOUNT_ID ??= readConfig().account_id;

export const stamp = (date = new Date()) => date.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '');

export function seconds(since) {
  return `${((Date.now() - since) / 1000).toFixed(1)} s`;
}

export function size(bytes) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
