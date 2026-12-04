// Builds the partner kit: what a partner's agent downloads to draw our
// prompts (the Copy button on /partners tells it to). It holds each request
// as a file, requests/<prompt id>.txt, and nothing else: the instructions
// and the rules are in the prompt the partner copies (scripts/content.mjs).
//
//   node scripts/partner-kit.mjs [--out <dir>]     default .cache/partner-kit
//   node scripts/partner-kit.mjs --skip <id,id>    leave those prompts out: a kit for one
//                                                  submitter holding only what they haven't sent
//
// Writes <out>/vectorbench-partner-kit/ and <out>/vectorbench-partner-kit.zip.
// The site build (scripts/build.mjs) serves the zip at /partners/kit.zip.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { instruction, prompts } from "../bench.config.mjs";
import { partnerRules } from "./content.mjs";
import { zipFolder } from "./zip.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const NAME = "vectorbench-partner-kit";
const SITE = "https://vectorbench.ai";

/** The dataset: every prompt we ask for now, with the exact request it's given as. */
export const dataset = (origin, version) => ({
  name: "VectorBench prompts",
  version,
  about: `${origin}/partners`,
  request: instruction("{prompt}"),
  rules: partnerRules,
  prompts: prompts.map(({ id, text }) => ({ id, text, request: instruction(text) })),
  submit: { page: `${origin}/partners`, api: `${origin}/api/partners` },
});

/** Builds the kit in `out`, without the prompts in `skip`; answers with the zip's path. */
export async function buildKit(out, { skip = [] } = {}) {
  const OUT = resolve(out);
  const KIT = join(OUT, NAME);
  await rm(OUT, { recursive: true, force: true });
  await mkdir(join(KIT, "requests"), { recursive: true });

  const write = (path, text) =>
    writeFile(join(KIT, path), text.endsWith("\n") ? text : `${text}\n`);

  // Each request is named after its prompt, and so is the drawing that answers it.
  for (const { id, text } of prompts.filter((p) => !skip.includes(p.id))) await write(join("requests", `${id}.txt`), instruction(text));

  await writeFile(join(OUT, `${NAME}.zip`), zipFolder(OUT, NAME));
  return join(OUT, `${NAME}.zip`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const skip = option("--skip")?.split(",").filter(Boolean) ?? [];
  for (const id of skip) if (!prompts.some((p) => p.id === id)) console.log(`(${id} isn't a current prompt; nothing to leave out)`);
  const zip = await buildKit(option("--out") ?? join(ROOT, ".cache", "partner-kit"), { skip });
  console.log(`${zip}  (${prompts.filter((p) => !skip.includes(p.id)).length} prompts)`);
}
