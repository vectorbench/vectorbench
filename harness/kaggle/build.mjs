#!/usr/bin/env node
// Writes VectorBench's public prompts as a dataset of Harbor tasks
// (harness/kaggle/tasks.mjs), one folder per prompt.
//
//   node harness/kaggle/build.mjs                    every public prompt, into harness/kaggle/out/tasks/
//   node harness/kaggle/build.mjs --prompt chess-knight
//   node harness/kaggle/build.mjs --vendor           each task carries the sandbox's build context,
//                                                    for a runner that can't pull our image
//   node harness/kaggle/build.mjs --image ghcr.io/…  FROM another tag of the sandbox image
//   node harness/kaggle/build.mjs --out <dir>
//
// The output folder is emptied first. Nothing is uploaded.

import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { EXECUTABLE, SANDBOX, taskFiles, taskName, taskPrompts } from './tasks.mjs';

export const DEFAULT_OUT = fileURLToPath(new URL('out/tasks/', import.meta.url));

/** Writes the tasks and returns their folders. */
export function build({ out = DEFAULT_OUT, only, vendor = false, image = SANDBOX.image } = {}) {
  const chosen = taskPrompts().filter((prompt) => !only || prompt.id === only);
  if (only && !chosen.length) throw new Error(`There is no public prompt "${only}". \`npx vectorbench prompts\` lists them.`);
  rmSync(out, { recursive: true, force: true });
  const folders = [];
  for (const prompt of chosen) {
    const folder = join(out, taskName(prompt.id));
    for (const [path, text] of Object.entries(taskFiles(prompt, { vendor, image }))) {
      const file = join(folder, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      if (EXECUTABLE.has(path)) chmodSync(file, 0o755);
    }
    folders.push(folder);
  }
  return folders;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, prompt: { type: 'string' }, vendor: { type: 'boolean' }, image: { type: 'string' } } });
  const folders = build({ out: values.out ? resolve(values.out) : DEFAULT_OUT, only: values.prompt, vendor: values.vendor, image: values.image });
  console.log(`${folders.length} task${folders.length === 1 ? '' : 's'} in ${dirname(folders[0])}`);
}
