// The site on this machine, in one command: builds it, brings the local
// database up to date without asking, fills an empty arena with made-up
// models, drawings and votes, then serves it.
//
//   npm run dev                  http://localhost:8788
//   npm run dev -- --port 9000   anything after -- goes to `wrangler dev`
//   npm run dev -- --no-seed     leave an empty database empty
//
// Nothing here touches the live site: every wrangler call is --local.

import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Wrangler's own entry, run with this Node: no shell, so it works the same on Windows.
const WRANGLER = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

const args = process.argv.slice(2).filter((arg) => arg !== '--no-seed');
const seed = !process.argv.includes('--no-seed');

const step = (label, command, commandArgs, env = {}) => {
  console.log(`\n${label}`);
  const ran = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (ran.status !== 0) {
    console.error(`\nThat step failed (${[command, ...commandArgs].join(' ')}); the lines above say why.`);
    process.exit(ran.status ?? 1);
  }
};

step('Building the site…', process.execPath, ['scripts/build.mjs']);
// CI=true: wrangler applies the migrations without stopping to ask.
step('Bringing the local database up to date…', process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local'], { CI: 'true' });

if (seed) {
  const asked = spawnSync(process.execPath, [WRANGLER, 'd1', 'execute', 'DB', '--local', '--json', '--command', 'SELECT COUNT(*) AS n FROM models'], { cwd: ROOT, encoding: 'utf8' });
  let models = -1;
  try {
    models = JSON.parse(asked.stdout)[0].results[0].n;
  } catch {}
  if (models === 0) step('The arena is empty: filling it with made-up models, drawings and votes…', process.execPath, ['scripts/arena.mjs', 'seed']);
  else if (models < 0) console.log('\nCould not count the local models, so nothing was seeded. `npm run arena -- seed` does it by hand.');
}

const port = args.includes('--port') ? [] : ['--port', '8788'];
const serving = spawn(process.execPath, [WRANGLER, 'dev', ...port, ...args], { cwd: ROOT, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => serving.kill(signal));
serving.on('exit', (code) => process.exit(code ?? 0));
