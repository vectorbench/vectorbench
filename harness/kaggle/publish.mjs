#!/usr/bin/env node
// Gets VectorBench's two Kaggle datasets ready to upload with the Kaggle CLI.
// It uploads nothing: `kaggle datasets create` does that, with the owner's
// token (README.md, "Publish").
//
//   node harness/kaggle/publish.mjs                      as the Kaggle user or organisation "vectorbench"
//   node harness/kaggle/publish.mjs --owner <slug>       as another account
//   node harness/kaggle/publish.mjs --drawings <dir>     the drawings dataset from somewhere other than export/dataset/
//   node harness/kaggle/publish.mjs --no-vendor          tasks FROM the prebuilt sandbox image instead of carrying its build context
//
// Writes harness/kaggle/out/kaggle/:
//   harbor-tasks/  the 21 public prompts as Harbor tasks, each carrying the
//                  sandbox's build context, so any Harbor runner (Kaggle's
//                  included) can build it, plus dataset-metadata.json
//   drawings/      the open SVG dataset that `npm run export:public` builds
//                  (the one on Hugging Face), plus dataset-metadata.json
//
// Neither dataset ranks anything. The ranking is made only by blind votes at
// vectorbench.ai, and both descriptions say so.
//
// Before anything is left to upload, every file in both folders goes through
// the public export's own scan (scripts/export-public.mjs): the held-out
// prompts, key shapes and other secrets, email addresses, home paths. Any
// finding empties both folders and fails the run.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from './build.mjs';
import { taskPrompts } from './tasks.mjs';

export const OUT = fileURLToPath(new URL('out/kaggle/', import.meta.url));
export const DEFAULT_DRAWINGS = fileURLToPath(new URL('../../export/dataset/', import.meta.url));
export const DEFAULT_OWNER = 'vectorbench';

const RANKING = 'This dataset ranks nothing. VectorBench ranks models only by blind votes: people see two drawings of the same prompt, without model names, and pick the better one. The ranking is at https://vectorbench.ai, and how it works is at https://vectorbench.ai/method.';

/** Kaggle's limits on dataset metadata (kaggle-api docs and site rules): fails loudly before an upload would. */
export function checkMetadata(meta) {
  const problems = [];
  if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]\/[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(meta.id)) problems.push(`id "${meta.id}" is not owner/slug, 3 to 50 characters each, lowercase letters, digits and dashes`);
  if (meta.title.length < 6 || meta.title.length > 50) problems.push(`title is ${meta.title.length} characters; Kaggle takes 6 to 50`);
  if (meta.subtitle.length < 20 || meta.subtitle.length > 80) problems.push(`subtitle is ${meta.subtitle.length} characters; Kaggle takes 20 to 80`);
  if (!meta.licenses?.length) problems.push('no licence');
  if (problems.length) throw new Error(`dataset-metadata.json for ${meta.id}: ${problems.join('; ')}`);
  return meta;
}

export function tasksMetadata(owner = DEFAULT_OWNER) {
  const prompts = taskPrompts();
  return checkMetadata({
    title: 'VectorBench Harbor tasks',
    subtitle: `${prompts.length} SVG drawing tasks for AI agents, in Harbor format`,
    id: `${owner}/vectorbench-harbor-tasks`,
    licenses: [{ name: 'CC-BY-4.0' }],
    description: `# VectorBench Harbor tasks

VectorBench's ${prompts.length} public prompts as tasks in [Harbor](https://docs.harborframework.com) format, the format Kaggle Benchmarks runs. Each task gives a model the request VectorBench gives every model, word for word: draw the prompt as an SVG, in a Linux sandbox with no network, with bash, a Chromium renderer and its own tools to look at its work, in up to 180 minutes. The model leaves its drawing at \`/work/drawing.svg\`.

A task passes when the drawing passes VectorBench's own SVG check (no scripts, nothing loaded from outside the file, under 200 KB) and Chromium draws it as something other than a blank square. Passing is all a task decides.

${RANKING}

## Each task

- \`instruction.md\`: the request.
- \`task.toml\`: Harbor schema 1.4. 180 minutes for the agent, 2 CPUs and 4 GB, no network for the sandbox or the verifier, and the drawing kept as the artifact.
- \`environment/\`: the sandbox every model draws in, as a Docker build context.
- \`tests/\`: the verifier. It writes \`reward.txt\` (1 or 0), \`verdict.json\`, and the checked SVG and a PNG of it.
- \`solution/solve.sh\`: a placeholder that passes, for \`harbor run -a oracle\`. It is not a drawing of the prompt.

## Run them

\`\`\`bash
harbor run -p . -a oracle   # every task should pass
harbor run -p . -a nop      # every task should fail
\`\`\`

## The prompts

${prompts.map((p) => `- \`${p.id}\`: ${p.text}`).join('\n')}

## Licence

The prompts and the request are CC BY 4.0 (VectorBench, https://vectorbench.ai). The scripts, the Dockerfile and the sandbox's tools are Apache-2.0, from https://github.com/vectorbench/vectorbench, where \`harness/kaggle/\` builds these tasks.
`,
  });
}

/** The Hugging Face card's text, without its YAML front matter. */
const withoutFrontMatter = (card) => card.replace(/^---\n[\s\S]*?\n---\n+/, '');

export function drawingsMetadata(card, owner = DEFAULT_OWNER) {
  return checkMetadata({
    title: 'VectorBench drawings',
    subtitle: 'SVGs that frontier AI models drew for a blind voting arena',
    id: `${owner}/vectorbench-drawings`,
    licenses: [{ name: 'CC0-1.0' }],
    description: `${withoutFrontMatter(card).trim()}\n\n## On Kaggle\n\nThe same release as https://huggingface.co/datasets/vectorbench/drawings. The \`svg/\` folder holds one file per drawing as \`svg/<prompt>/<model>.svg\`, and \`drawings.jsonl\` has one row per drawing.\n\n${RANKING}\n`,
  });
}

/** Writes both folders and returns them, with the commands that upload them. */
export function prepare({ owner = DEFAULT_OWNER, drawings = DEFAULT_DRAWINGS, out = OUT, vendor = true } = {}) {
  rmSync(out, { recursive: true, force: true });
  const tasks = join(out, 'harbor-tasks');
  build({ out: tasks, vendor });
  writeFileSync(join(tasks, 'dataset-metadata.json'), `${JSON.stringify(tasksMetadata(owner), null, 2)}\n`);

  const folders = { tasks };
  if (existsSync(join(drawings, 'drawings.jsonl'))) {
    const target = join(out, 'drawings');
    mkdirSync(target, { recursive: true });
    cpSync(drawings, target, { recursive: true, filter: (path) => !path.endsWith('/.git') && !path.includes('/.git/') });
    const card = readFileSync(join(drawings, 'README.md'), 'utf8');
    writeFileSync(join(target, 'dataset-metadata.json'), `${JSON.stringify(drawingsMetadata(card, owner), null, 2)}\n`);
    folders.drawings = target;
    folders.drawingsBuilt = statSync(join(drawings, 'drawings.jsonl')).mtime;
  }
  return folders;
}

const EXPORT_TOOLS = fileURLToPath(new URL('../../scripts/export-public.mjs', import.meta.url));

/**
 * The name the export's scan knows a tasks-folder file by: a vendored copy
 * is named as its source in the public repository, so the same rules and the
 * same reasoned suppressions apply (the sandbox user's own home folder, in
 * harness/Dockerfile, say). Everything else is kaggle/harbor-tasks/<path>.
 */
export function scanLabel(path) {
  const inTask = path.split('/').slice(1).join('/');
  if (inTask === 'environment/Dockerfile') return 'public/harness/Dockerfile';
  if (inTask.startsWith('environment/box/')) return `public/harness/box/${inTask.slice('environment/box/'.length)}`;
  if (inTask === 'environment/svg.js') return 'public/worker/svg.js';
  if (inTask === 'tests/verify.mjs') return 'public/harness/kaggle/verify.mjs';
  return `kaggle/harbor-tasks/${path}`;
}

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) yield relative(dir, join(entry.parentPath ?? entry.path, entry.name));
  }
}

/**
 * Runs the public export's scan over both upload folders. Returns { files,
 * heldOut (how many held-out strings were looked for), findings } with
 * suppressions applied, or { skipped } where there is no export tooling: the
 * public repository, which has no held-out prompts either.
 */
export async function scanUploads(folders, { tools } = {}) {
  if (!tools) {
    if (!existsSync(EXPORT_TOOLS)) return { skipped: 'no scripts/export-public.mjs here', files: 0, heldOut: 0, findings: [] };
    tools = await import(pathToFileURL(EXPORT_TOOLS).href);
  }
  const heldOut = await tools.workingTreeHeldOut();
  const findings = [];
  let count = 0;
  const scan = (dir, label) => {
    for (const path of files(dir)) {
      count += 1;
      findings.push(...tools.scanText(label(path), textOf(path, readFileSync(join(dir, path))), { heldOut }));
    }
  };
  scan(folders.tasks, scanLabel);
  if (folders.drawings) scan(folders.drawings, (path) => `dataset/${path}`);
  return { files: count, heldOut: heldOut.length, findings: tools.suppress(findings).standing };
}

/**
 * What a file says, as the scan should read it: a dataset-metadata.json by
 * its values (Kaggle shows the description unescaped, and in the JSON a "\n"
 * runs into the next word), anything else as it is.
 */
export function textOf(path, buffer) {
  if (path.endsWith('dataset-metadata.json')) {
    const strings = [];
    const collect = (value) => (typeof value === 'string' ? strings.push(value) : value && typeof value === 'object' && Object.values(value).forEach(collect));
    collect(JSON.parse(buffer.toString('utf8')));
    return strings.join('\n');
  }
  return buffer.toString(buffer.subarray(0, 8000).includes(0) ? 'latin1' : 'utf8');
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const { values } = parseArgs({ options: { owner: { type: 'string' }, drawings: { type: 'string' }, 'no-vendor': { type: 'boolean' } } });
  const folders = prepare({ owner: values.owner ?? DEFAULT_OWNER, drawings: values.drawings ? resolve(values.drawings) : DEFAULT_DRAWINGS, vendor: !values['no-vendor'] });
  const scan = await scanUploads(folders);
  if (scan.findings.length) {
    rmSync(OUT, { recursive: true, force: true });
    console.error(`Not ready: the export's scan found ${scan.findings.length} thing${scan.findings.length === 1 ? '' : 's'} that must not be published, so both folders were emptied:`);
    // The line itself isn't printed: for a held-out prompt, it would be the prompt.
    for (const f of scan.findings.slice(0, 50)) console.error(`  ${f.file}:${f.line}  ${f.rule}`);
    process.exit(1);
  }
  console.log(scan.skipped ? `Not scanned: ${scan.skipped}.` : `Scanned ${scan.files} files for ${scan.heldOut} held-out strings, secrets, addresses and home paths: nothing found.\n`);
  const rel = (path) => path.replace(`${process.cwd()}/`, '');
  console.log(`Ready to upload, as ${values.owner ?? DEFAULT_OWNER}:\n`);
  console.log(`  kaggle datasets create -p ${rel(folders.tasks)} -r tar --public`);
  if (folders.drawings) {
    console.log(`  kaggle datasets create -p ${rel(folders.drawings)} -r tar --public`);
    console.log(`\nThe drawings are the export:public release built ${folders.drawingsBuilt.toISOString().slice(0, 10)}. For a newer one, run \`npm run export:public\` first.`);
  } else {
    console.log(`\nNo drawings dataset: there is no ${rel(DEFAULT_DRAWINGS)}drawings.jsonl. Run \`npm run export:public\` first.`);
  }
  console.log('\nLater versions: kaggle datasets version -p <folder> -m "<what changed>" -r tar');
}
