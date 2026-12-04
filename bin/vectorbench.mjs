#!/usr/bin/env node
// The `vectorbench` command: the same scripts as the npm scripts, under one name.
//
//   npx vectorbench@latest draw --model gpt-6.2-astra     no clone needed
//   npx vectorbench@latest doctor
//
// In a clone of the repository: `npx vectorbench <command>` or `node bin/vectorbench.mjs <command>`.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const HELP = `vectorbench ${version}: draw VectorBench's prompts with your own model (https://vectorbench.ai)

  vectorbench draw --model <id>     draw every prompt with one model and zip the drawings to send
                                    (--prompt <id> for one first; \`vectorbench draw --help\` lists the options)
  vectorbench doctor                check this machine has what a drawing run needs
  vectorbench prompts               list the prompts
  vectorbench dev                   run the site locally with made-up data (in a clone of the repository)

Drawings go to https://vectorbench.ai/partners.`;

// Each command is a script that reads its own arguments from process.argv.
const run = (script, args) => {
  const path = join(ROOT, 'scripts', script);
  process.argv = [process.argv[0], path, ...args];
  return import(pathToFileURL(path).href);
};

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'draw':
    process.env.VB_COMMAND = 'vectorbench draw';
    await run('partner.mjs', rest);
    break;
  case 'doctor':
    await run('doctor.mjs', rest);
    break;
  case 'prompts': {
    const { prompts } = await import(pathToFileURL(join(ROOT, 'bench.config.mjs')).href);
    const width = Math.max(...prompts.map((p) => p.id.length));
    for (const { id, text } of prompts) console.log(`${id.padEnd(width)}  ${text}`);
    break;
  }
  case 'dev':
    if (!existsSync(join(ROOT, 'scripts', 'dev.mjs')) || !existsSync(join(ROOT, 'wrangler.jsonc'))) {
      console.error('`vectorbench dev` runs the site from a clone of the repository:\n\n  git clone https://github.com/vectorbench/vectorbench.git\n  cd vectorbench\n  npm install\n  npm run dev');
      process.exit(1);
    }
    await run('dev.mjs', rest);
    break;
  case '--version':
  case '-v':
    console.log(version);
    break;
  case undefined:
  case 'help':
  case '--help':
  case '-h':
    console.log(HELP);
    break;
  default:
    console.error(`There is no "${command}" command.\n\n${HELP}`);
    process.exit(1);
}
