// Runs the arena's back office against the D1 database, through Wrangler.
// Works on the local dev database unless you add --remote; add --env staging
// as well for the staging copy.
//
//   npm run arena -- status                         counts of everything
//   npm run arena -- sync                           loads the prompts and models in bench.config.mjs
//   npm run arena -- add --prompt <id> --model <id> --svg <file> [--post <x-post-url>]
//                        [--x <handle> | --discord <name> [--discord-id <id>]]
//                        [--effort <setting>]
//                                                   puts one drawing straight into the arena, e.g. one
//                                                   a trusted producer posted on X
//   npm run arena -- import <dir>                   adds models, prompts and drawings from <dir>/manifest.json
//   npm run arena -- model add <id> "<name>" [--provider "<who>"]
//   npm run arena -- model off <id> | on <id>       stop or resume showing a model
//   npm run arena -- prompt add <id> "<text>"
//   npm run arena -- prompt off <id> | on <id>      take a prompt and its drawings out of the arena, or back
//   npm run arena -- partners [--all]               partner applications waiting for a decision (or all of them)
//   npm run arena -- partners approve <id> [--note "<why>"] | decline <id> [--note "<why>"]
//                                                   the partner is emailed; approved, they send drawings by
//                                                   signing in at /partners. Decline also switches their key off
//   npm run arena -- partners off <id> | on <id>    suspend a partner (their key stops working, live drawings
//                                                   stay) or restore them
//   npm run arena -- partners setups [<partner-id>] [--full]
//                                                   each setup with its drawings counted by status
//   npm run arena -- partners house [--new-key]     VectorBench's own partner record, for drawings we send
//                                                   through the partner API ourselves; its key goes in .env
//   npm run arena -- partners pending               partners' drawings waiting for review, by setup
//   npm run arena -- partners live <setup-id> [--note "<why>"]
//                                                   every pending drawing of that setup goes live
//   npm run arena -- partners reject <setup-id> --note "<why>"
//                                                   every pending drawing of that setup is rejected
//   npm run arena -- pending                        submissions waiting for review
//   npm run arena -- show <id>                      details; saves the drawing to .cache/arena/<id>.svg
//   npm run arena -- approve <id> [--model <id>]    puts a submission into the arena
//   npm run arena -- reject <id> [--note "<why>"]
//   npm run arena -- retire <id>                    takes a live drawing out
//   npm run arena -- post <id> <x-post-url>         shows that X post under the drawing (or refreshes it)
//   npm run arena -- post <id> none                 removes the post from the drawing
//   npm run arena -- check <id>                     re-runs the check of a drawing against its post
//
// A drawing is only paired with an X post if its SVG code draws the picture
// in that post: the code is rendered and compared with the post's picture
// (scripts/match.mjs). On add, approve, post and import you can pass
//   --image <file>   compare with this picture instead (a post with no picture, or a video)
//   --unchecked      pair them without checking
//   npm run arena -- recount                        rebuilds vote totals from the votes table
//   npm run arena -- round                          the votes since the latest new drawings went live
//   npm run arena -- round start [--at <iso time>]  new drawings are live: count only votes from now (or
//                                                   --at) once they reach 1,000, 100 a model (worker/round.js)
//   npm run arena -- round now | cancel             switch to that round at once, or call it off
//   npm run arena -- audit [--days 7]               voters, addresses and networks whose recent votes look
//                                                   scripted, each with the command that voids it
//   npm run arena -- void <voter|address|network> <key> --note "<why>"
//                                                   takes its votes out of the count; the votes are kept,
//                                                   and its later votes are stored uncounted
//   npm run arena -- unvoid <voter|address|network> <key>
//                                                   counts them again
//   npm run arena -- voids                          what has been voided, and why
//   npm run arena -- traffic [--days 14]            page views by day, page and referring site
//   npm run arena -- seed                           local only: made-up models, drawings and votes
//
// manifest.json:
//   { "models":  [{ "id": "vela-2", "name": "Vela 2", "provider": "Parallax Labs", "prerelease": false }],
//     "prompts": [{ "id": "lighthouse", "text": "A lighthouse at night" }],
//     "entries": [{ "prompt": "lighthouse", "model": "vela-2", "file": "lighthouse/vela-2.svg", "effort": "max",
//                   "credit": { "platform": "x", "handle": "someone" },
//                   "post": "https://x.com/someone/status/123" }] }
//   `post` is the X post the drawing came from; it also sets the credit.
//   `creditAlso` is a second credit, shown after the first ({ platform, handle, userId }).
//   `maxKB` lets one drawing in over the 200 KB limit, when the owner has decided to.
//   `prerelease` marks a stealth model: one that isn't out yet, listed under a code name we give it
//   (e.g. "Cherry", provider null) and marked "Stealth test model".
//   `effort` is the reasoning setting the drawing was made at; leave it out if it isn't known.

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanSvg } from '../worker/svg.js';
import { PostError, fetchPost } from '../worker/xpost.js';
import { COLUMNS, RECOUNT, findings, unvoidStatements, voidStatements } from './audit.mjs';
import { PROGRESS, ROUND_VOTES, ROUND_VOTES_PER_MODEL } from '../worker/round.js';
import { PASS, download, openMatcher, postPictures } from './match.mjs';
import { clean, line } from './terminal.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CACHE = join(ROOT, '.cache/arena');

const args = process.argv.slice(2);
const flags = {};
const words = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--remote') flags.remote = true;
  else if (args[i] === '--unchecked') flags.unchecked = true;
  else if (args[i] === '--all') flags.all = true;
  else if (args[i] === '--full') flags.full = true;
  else if (args[i] === '--new-key') flags['new-key'] = true;
  else if (args[i].startsWith('--')) flags[args[i].slice(2)] = args[++i];
  else words.push(args[i]);
}
const [command = 'status', ...rest] = words;
const where = flags.remote ? '--remote' : '--local';
if (flags.env && flags.env !== 'staging') fail(`There is no ${flags.env} environment. Use --env staging.`);
const envArgs = flags.env ? ['--env', flags.env] : [];
// What to call the database being worked on.
const database = !flags.remote ? 'Local' : flags.env ? 'Staging' : 'Live';

// Much of what is printed was written by someone else: a submitter's model
// name, a producer's handle, an X post, a referring site. Everything goes
// through clean() so none of it can steer the terminal, and values that
// belong on one line go through line() where they are put into the text.
const say = (text = '') => console.log(clean(text));

function fail(message) {
  console.error(clean(message));
  process.exit(1);
}

function wrangler(extra) {
  try {
    return execFileSync('wrangler', ['d1', 'execute', 'DB', where, ...envArgs, '--json', ...extra], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    fail(`Wrangler failed:\n${error.stderr || error.stdout || error.message}`);
  }
}

function query(sql) {
  const out = wrangler(['--command', sql]);
  const rows = JSON.parse(out.slice(out.indexOf('[')))[0].results;
  // Wrangler prints a local database's NULLs as the string "null".
  if (!flags.remote) for (const row of rows) for (const key in row) if (row[key] === 'null') row[key] = null;
  return rows;
}

/** Runs many statements from a file; what bulk writes use. */
function run(statements) {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, 'run.sql');
  writeFileSync(file, statements.join('\n') + '\n');
  wrangler(['--file', file]);
}

const q = (value) => (value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);
const now = () => new Date().toISOString();
const newId = () => `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const slug = (value, what) => {
  if (!/^[a-z0-9][a-z0-9.-]{0,39}$/.test(value ?? '')) fail(`Give ${what} as a short lowercase id, like vela-2.`);
  return value;
};
const entryId = (value) => {
  if (!/^[0-9a-z]+-[0-9a-f]{8}$/.test(value ?? '')) fail('Give a drawing id from `npm run arena -- pending`.');
  return value;
};
const pad = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width));

// What to add to a command we print, so it runs on the database this one did.
const onThisDatabase = `${flags.remote ? ' --remote' : ''}${flags.env ? ` --env ${flags.env}` : ''}`;
const countedVotes = () => query(`SELECT COUNT(*) AS n FROM votes WHERE counted = 1`)[0].n;

// The reason `audit` suggests for each kind of finding; edit it before running.
const VOID_NOTES = { 'one-sided': 'one-sided voting', burst: 'burst of votes', fast: 'votes too fast to be read', crowded: 'many voter IDs on one address' };

/** A void or unvoid target from the command line, or the end of the command. */
function voidTarget(usage) {
  const [kind, key] = rest;
  if (!kind || !key) fail(`Usage: ${usage}`);
  return { kind, key };
}

const real = (value) => (value === null || value === undefined ? 'NULL' : String(Number(value)));

/**
 * `post` is what fetchPost returns, or just { url, id } when the words haven't
 * been fetched. `check` is what checkAgainstPost returns: null if not checked.
 * `effort` is the reasoning setting the drawing was made at: null if not known.
 */
// D1 refuses an SQL statement over 100 KB, and these statements carry the
// drawing in their text (wrangler's --file can't bind parameters). A larger
// drawing goes in held back with its first piece, the rest is appended piece
// by piece, and only then is it given its status. A drawing that's already
// in the database (same hash) isn't inserted, so the appends touch nothing.
const STATEMENT_BYTES = 90_000;
const PIECE_CHARS = 20_000;

/** `text` in pieces whose quoted form stays well under the statement limit. */
function pieces(text) {
  const out = [];
  for (let at = 0; at < text.length; ) {
    let size = PIECE_CHARS;
    while (size > 1 && Buffer.byteLength(q(text.slice(at, at + size))) > STATEMENT_BYTES / 2) size = Math.floor(size / 2);
    out.push(text.slice(at, at + size));
    at += size;
  }
  return out;
}

/** The SQL that adds one drawing: one statement, or several for a large drawing. */
function entryInsert({ id = newId(), prompt, model, modelClaim = null, svg, status, source, credit, creditAlso = null, post = null, check = null, effort = null, maxKB = null }) {
  const tidy = cleanSvg(svg, maxKB ? { maxBytes: maxKB * 1024 } : {}).svg;
  const by = credit ?? (post?.handle ? { platform: 'x', handle: post.handle } : null);
  const insert = (body, as) => `INSERT OR IGNORE INTO entries (id, prompt_id, model_id, model_claim, svg, svg_hash, status, source, credit_platform, credit_handle, credit_user_id, credit_also, post_url, post_id, post_text, post_author, post_handle, post_date, post_checked_at, post_changed, effort, created_at, reviewed_at)
    VALUES (${q(id)}, ${q(prompt)}, ${q(model)}, ${q(modelClaim)}, ${q(body)}, ${q(sha256(tidy))}, ${q(as)}, ${q(source)}, ${q(by?.platform)}, ${q(by?.handle)}, ${q(by?.userId)}, ${q(creditAlso ? JSON.stringify(creditAlso) : null)}, ${q(post?.url)}, ${q(post?.id)}, ${q(post?.text)}, ${q(post?.author)}, ${q(post?.handle)}, ${q(post?.date)}, ${q(check ? now() : null)}, ${real(check?.changed)}, ${q(effort || null)}, ${q(now())}, ${as === 'live' ? q(now()) : 'NULL'});`;
  const whole = insert(tidy, status);
  if (Buffer.byteLength(whole) <= STATEMENT_BYTES) return whole;
  const [first, ...rest] = pieces(tidy);
  return [
    insert(first, 'pending'),
    ...rest.map((piece) => `UPDATE entries SET svg = svg || ${q(piece)} WHERE id = ${q(id)} AND status = 'pending';`),
    ...(status === 'pending' ? [] : [`UPDATE entries SET status = ${q(status)}, reviewed_at = ${status === 'live' ? q(now()) : 'NULL'} WHERE id = ${q(id)} AND status = 'pending';`]),
  ].join('\n');
}

const postUpdate = (id, post, check) =>
  `UPDATE entries SET post_url = ${q(post.url)}, post_id = ${q(post.id)}, post_text = ${q(post.text)}, post_author = ${q(post.author)}, post_handle = ${q(post.handle)}, post_date = ${q(post.date)},
     post_checked_at = ${q(check ? now() : null)}, post_changed = ${real(check?.changed)},
     credit_platform = COALESCE(credit_platform, 'x'), credit_handle = COALESCE(credit_handle, ${q(post.handle)}) WHERE id = ${q(id)};`;

let matcher;
const percent = (share) => `${(share * 100).toFixed(share < 0.01 ? 2 : 1)}%`;

/**
 * Does this SVG code draw the picture in the post? Returns the comparison
 * ({ changed, structure, matches }), or null when --unchecked was passed.
 * `why` is set instead of `matches` when there was nothing to compare with.
 */
async function comparePost(svg, post) {
  if (flags.unchecked) return null;
  let pictures;
  if (flags.image) {
    const type = { png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[flags.image.split('.').pop().toLowerCase()] ?? 'image/jpeg';
    try {
      pictures = [{ bytes: readFileSync(resolve(flags.image)), type }];
    } catch {
      fail(`Can't read ${flags.image}.`);
    }
  } else {
    let urls;
    try {
      urls = await postPictures(post.id);
    } catch (error) {
      return { matches: false, why: `${error.message} Save the post's picture and pass --image <file>, or pass --unchecked.` };
    }
    if (!urls.length) return { matches: false, why: 'The post has no picture to compare the drawing with. Save what it shows and pass --image <file>, or pass --unchecked.' };
    pictures = await Promise.all(urls.map(download));
  }
  matcher ??= await openMatcher();
  const result = await matcher.compare(cleanSvg(svg).svg, pictures);
  if (!result.matches) {
    result.why =
      result.changed > PASS.changed
        ? `The SVG code doesn't draw what the post shows: ${percent(result.changed)} of the picture differs (the limit is ${percent(PASS.changed)}).`
        : 'The SVG code doesn’t draw what the post shows: the two pictures are structured differently.';
  }
  return result;
}

/** comparePost, ending the command if the code and the post don't match. */
async function checkAgainstPost(svg, post) {
  const result = await comparePost(svg, post);
  if (result && !result.matches) fail(`${result.why}\nNothing was changed. Pass --unchecked to pair them anyway.`);
  return result;
}

const checkedLine = (check) => (check ? `Checked: the code draws the post's picture (${percent(check.changed)} differs).` : 'Not checked against the post (--unchecked).');

/** Reads a post from X, ending the command with X's reason if it can't. */
async function lookUp(url) {
  try {
    return await fetchPost(url);
  } catch (error) {
    if (error instanceof PostError) fail(`${url}: ${error.message}`);
    throw error;
  }
}

const modelUpsert = (m) =>
  `INSERT INTO models (id, name, provider, prerelease, created_at) VALUES (${q(slug(m.id, 'the model'))}, ${q(m.name)}, ${q(m.provider)}, ${m.prerelease ? 1 : 0}, ${q(now())})
   ON CONFLICT (id) DO UPDATE SET name = excluded.name, provider = excluded.provider, prerelease = excluded.prerelease;`;
const promptUpsert = (p) =>
  `INSERT INTO prompts (id, text, created_at) VALUES (${q(slug(p.id, 'the prompt'))}, ${q(p.text)}, ${q(now())})
   ON CONFLICT (id) DO UPDATE SET text = excluded.text;`;

const commands = {
  status() {
    const [row] = query(`SELECT
      (SELECT COUNT(*) FROM models WHERE active = 1) AS models,
      (SELECT COUNT(*) FROM prompts WHERE active = 1) AS prompts,
      (SELECT COUNT(*) FROM entries WHERE status = 'live') AS live,
      (SELECT COUNT(*) FROM entries WHERE status = 'pending') AS pending,
      (SELECT COUNT(*) FROM votes WHERE counted = 1) AS votes,
      (SELECT COUNT(DISTINCT voter_id) FROM votes) AS voters,
      (SELECT COUNT(*) FROM votes WHERE counted = 1 AND created_at >= ${q(new Date(Date.now() - 7 * 86_400_000).toISOString())}) AS week_votes,
      (SELECT COUNT(DISTINCT voter_id) FROM votes WHERE counted = 1 AND created_at >= ${q(new Date(Date.now() - 7 * 86_400_000).toISOString())}) AS week_voters,
      (SELECT value FROM meta WHERE key = 'ratings_at') AS fitted`);
    say(`${database} database`);
    say(`  ${row.models} models, ${row.prompts} prompts, ${row.live} drawings in the arena`);
    say(`  ${row.pending} ${row.pending === 1 ? "submission" : "submissions"} waiting for review`);
    say(`  ${row.votes} votes from ${row.voters} voters`);
    say(`  ${row.week_votes} votes from ${row.week_voters} voters in the last 7 days`);
    say(`  ratings last fitted ${row.fitted ?? 'never'}`);
  },

  async sync() {
    const bench = await import('../bench.config.mjs');
    run([...bench.models.map(modelUpsert), ...bench.prompts.map(promptUpsert)]);
    say(`Loaded ${bench.models.length} models and ${bench.prompts.length} prompts from bench.config.mjs.`);
    say('Nothing was removed: use `model off <id>` for a model that should stop appearing.');
  },

  async add() {
    for (const name of ['prompt', 'model', 'svg']) if (!flags[name]) fail('Usage: add --prompt <id> --model <id> --svg <file> [--post <x-post-url>] [--x <handle>]');
    const prompt = slug(flags.prompt, 'the prompt');
    const model = slug(flags.model, 'the model');
    if (!query(`SELECT id FROM prompts WHERE id = ${q(prompt)}`).length) fail(`There is no prompt ${prompt}. \`npm run arena -- prompt\` lists them.`);
    if (!query(`SELECT id FROM models WHERE id = ${q(model)}`).length) fail(`There is no model ${model}. \`npm run arena -- model\` lists them.`);

    let svg;
    try {
      svg = readFileSync(resolve(flags.svg), 'utf8');
    } catch {
      fail(`Can't read ${flags.svg}.`);
    }
    const post = flags.post ? await lookUp(flags.post) : null;
    const check = post ? await checkAgainstPost(svg, post) : null;
    const credit = flags.x
      ? { platform: 'x', handle: flags.x.replace(/^@/, '') }
      : flags.discord
        ? { platform: 'discord', handle: flags.discord, userId: flags['discord-id'] }
        : null;

    const id = newId();
    let statement;
    try {
      statement = entryInsert({ id, prompt, model, svg, status: 'live', source: post || credit ? 'community' : 'house', credit, post, check, effort: flags.effort ?? null });
    } catch (error) {
      fail(`${flags.svg}: ${error.message}`);
    }
    run([statement]);
    if (!query(`SELECT id FROM entries WHERE id = ${q(id)}`).length) fail('That exact drawing is already in the database.');
    say(`${id} is in the arena: ${model} on ${prompt}.`);
    if (post) say(`Shown with the post by ${line(post.author)} (@${line(post.handle)}), ${line(post.date)}:\n  ${post.text.replace(/\n/g, '\n  ')}\n${checkedLine(check)}`);
  },

  async import() {
    const dir = resolve(rest[0] ?? fail('Give the folder that holds manifest.json.'));
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const statements = [...(manifest.models ?? []).map(modelUpsert), ...(manifest.prompts ?? []).map(promptUpsert)];
    const mismatched = [];
    for (const entry of manifest.entries ?? []) {
      try {
        const svg = readFileSync(join(dir, entry.file), 'utf8');
        const post = entry.post ? await lookUp(entry.post) : null;
        // One bad pairing shouldn't stop the rest: it's left out and listed.
        const check = post ? await comparePost(svg, post) : null;
        if (check && !check.matches) {
          mismatched.push(`${line(entry.file)} with ${line(entry.post)}: ${check.why}`);
          continue;
        }
        statements.push(
          entryInsert({ prompt: entry.prompt, model: entry.model, svg, status: 'live', source: entry.credit || post ? 'community' : 'house', credit: entry.credit, creditAlso: entry.creditAlso ?? null, post, check, effort: entry.effort ?? null, maxKB: entry.maxKB ?? null }),
        );
      } catch (error) {
        fail(`${entry.file}: ${error.message}`);
      }
    }
    const before = query(`SELECT COUNT(*) AS n FROM entries`)[0].n;
    run(statements);
    const after = query(`SELECT COUNT(*) AS n FROM entries`)[0].n;
    const skipped = (manifest.entries?.length ?? 0) - mismatched.length - (after - before);
    say(`Added ${after - before} drawings${skipped ? ` (${skipped} were already there)` : ''}.`);
    if (mismatched.length) say(`\nLeft out, because the code doesn't draw the post's picture:\n  ${mismatched.join('\n  ')}`);
  },

  model() {
    const [action, id, name] = rest;
    if (action === 'add') {
      if (!name) fail('Usage: model add <id> "<name>" [--provider "<who>"]');
      run([modelUpsert({ id, name, provider: flags.provider })]);
      say(`Saved model ${id}.`);
    } else if (action === 'on' || action === 'off') {
      run([`UPDATE models SET active = ${action === 'on' ? 1 : 0} WHERE id = ${q(slug(id, 'the model'))};`]);
      say(`${id} is ${action === 'on' ? 'back in' : 'out of'} new matchups.`);
    } else {
      for (const m of query(`SELECT id, name, provider, active FROM models ORDER BY name`)) {
        say(`${m.active ? ' ' : '×'} ${pad(line(m.id), 22)} ${pad(line(m.name), 26)} ${line(m.provider)}`);
      }
    }
  },

  prompt() {
    const [action, id, text] = rest;
    if (action === 'add') {
      if (!text) fail('Usage: prompt add <id> "<text>"');
      run([promptUpsert({ id, text })]);
      say(`Saved prompt ${id}.`);
    } else if (action === 'on' || action === 'off') {
      const known = query(`SELECT id FROM prompts WHERE id = ${q(slug(id, 'the prompt'))}`);
      if (!known.length) fail(`There is no prompt "${id}".`);
      // Its drawings stay in the record, and so do their votes; they just
      // aren't dealt, offered for submissions or shown as a prompt.
      run([`UPDATE prompts SET active = ${action === 'on' ? 1 : 0} WHERE id = ${q(id)};`]);
      say(`${id} is ${action === 'on' ? 'back in' : 'out of'} the arena.`);
    } else {
      for (const p of query(`SELECT id, text, active FROM prompts ORDER BY id`)) say(`${p.active ? ' ' : '×'} ${pad(line(p.id), 22)} ${line(p.text)}`);
    }
  },

  async partners() {
    const [action, id] = rest;
    const when = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') : '');
    const madeWith = (params) => {
      try {
        const said = JSON.parse(params)?.madeWith;
        return said ? `${line(said)}, ` : '';
      } catch {
        return '';
      }
    };
    const partnerId = (value) => {
      if (!/^[0-9a-z]+-[0-9a-f]{8}$/.test(value ?? '')) fail('Give a partner id from `npm run arena -- partners --all`.');
      return value;
    };
    const credit = (p) => line(`${p.credit_platform}:${p.credit_handle}`);

    if (action === 'approve' || action === 'decline') {
      const [found] = query(`SELECT id, status, email, email_verified, credit_platform, credit_handle FROM partners WHERE id = ${q(partnerId(id))}`);
      if (!found) fail('No partner with that id. `partners --all` lists them.');
      const status = action === 'approve' ? 'approved' : 'declined';
      if (found.status === status) return say(`Partner ${id} is already ${status}.`);
      const at = now();
      run([
        // A changed decision is emailed again, so notified_at starts over.
        `UPDATE partners SET status = ${q(status)}, decided_at = ${q(at)}, updated_at = ${q(at)}, notified_at = NULL${status === 'declined' ? ', key_hash = NULL' : ''}${flags.note ? `, note = ${q(flags.note)}` : ''} WHERE id = ${q(found.id)};`,
      ]);
      const told = found.email && found.email_verified
        ? `They are emailed at ${line(found.email)} within ten minutes`
        : 'They have no verified email, so they find out when they next sign in at /partners';
      return say(
        status === 'approved'
          ? `Approved ${credit(found)} (${database.toLowerCase()} database). ${told}, where signing in gives them their partner key.`
          : `Declined ${credit(found)} (${database.toLowerCase()} database). ${told}. Any key issued for it is switched off.`,
      );
    }

    if (action === 'off' || action === 'on') {
      const [found] = query(`SELECT id, status, credit_platform, credit_handle FROM partners WHERE id = ${q(partnerId(id))}`);
      if (!found) fail('No partner with that id. `partners --all` lists them.');
      if (action === 'off' && found.status !== 'approved') fail(`Only an approved partner can be suspended; ${credit(found)} is ${found.status}.`);
      if (action === 'on' && found.status !== 'suspended') fail(`Only a suspended partner can be switched back on; ${credit(found)} is ${found.status}.`);
      const status = action === 'off' ? 'suspended' : 'approved';
      run([`UPDATE partners SET status = ${q(status)}, updated_at = ${q(now())} WHERE id = ${q(found.id)};`]);
      return say(
        action === 'off'
          ? `Suspended ${credit(found)}: their key stops working. Drawings of theirs already live stay in the arena; \`retire <id>\` takes one out.`
          : `${credit(found)} is approved again, and their key works.`,
      );
    }

    // VectorBench's own partner record, for drawings we send through the
    // partner API ourselves: they go in by the same key and review as an
    // outside partner's. Nobody signs in for it, so `provider` and `subject`
    // (which the table needs) are placeholders no sign-in can produce. The
    // key is written to .env, never shown.
    if (action === 'house') {
      const { hashPartnerKey, newPartnerKey } = await import('../worker/partner.js');
      const variable = `VECTORBENCH_PARTNER_KEY${!flags.remote ? '_LOCAL' : flags.env ? `_${String(flags.env).toUpperCase()}` : ''}`;
      const [found] = query(`SELECT id, status FROM partners WHERE provider = 'google' AND subject = 'vectorbench-house'`);
      const id = found?.id ?? newId();
      const at = now();
      const statements = [];
      if (!found) {
        statements.push(
          `INSERT INTO partners (id, provider, subject, name, credit_platform, credit_handle, setup, status, note, created_at, updated_at, decided_at, notified_at)
           VALUES (${q(id)}, 'google', 'vectorbench-house', 'VectorBench', 'x', 'VectorBench', ${q('VectorBench’s own runs.')}, 'approved', 'house', ${q(at)}, ${q(at)}, ${q(at)}, ${q(at)});`,
        );
      }
      const envFile = join(ROOT, '.env');
      let env = '';
      try {
        env = readFileSync(envFile, 'utf8');
      } catch {}
      const hasKey = new RegExp(`^${variable}=vbp_[0-9a-f]{40}$`, 'm').test(env);
      if (!found || !hasKey || flags['new-key']) {
        const key = newPartnerKey();
        statements.push(`UPDATE partners SET key_hash = ${q(await hashPartnerKey(key))}, key_issued_at = ${q(at)}, updated_at = ${q(at)} WHERE id = ${q(id)};`);
        const kept = env.split('\n').filter((l) => !l.startsWith(`${variable}=`)).join('\n').replace(/\n*$/, '\n');
        writeFileSync(envFile, `${kept}${variable}=${key}\n`, { mode: 0o600 });
      }
      if (statements.length) run(statements);
      return say(`VectorBench’s own partner record is ${id} (${database.toLowerCase()} database). Its key is in .env as ${variable}${statements.length ? '' : ', as before'}.`);
    }

    if (action === 'setups') {
      const rows = query(
        `SELECT s.id, s.partner_id, s.model_id, s.effort, s.params, s.created_at, p.credit_platform, p.credit_handle,
           (SELECT COUNT(*) FROM entries e WHERE e.setup_id = s.id AND e.status = 'pending') AS pending,
           (SELECT COUNT(*) FROM entries e WHERE e.setup_id = s.id AND e.status = 'live') AS live,
           (SELECT COUNT(*) FROM entries e WHERE e.setup_id = s.id AND e.status = 'rejected') AS rejected,
           (SELECT COUNT(*) FROM entries e WHERE e.setup_id = s.id AND e.status = 'retired') AS retired
         FROM partner_setups s JOIN partners p ON p.id = s.partner_id
         ${id ? `WHERE s.partner_id = ${q(partnerId(id))}` : ''} ORDER BY s.created_at`,
      );
      if (!rows.length) return say('No setups yet.');
      for (const r of rows) {
        say(`── ${r.id}  ${when(r.created_at)}  ${credit(r)} (${r.partner_id})`);
        say(`  ${madeWith(r.params)}${line(r.model_id)}, effort ${line(r.effort)}`);
        say(`  drawings: ${r.pending} pending, ${r.live} live, ${r.rejected} rejected, ${r.retired} retired`);
        if (flags.full) {
          let params = r.params;
          try {
            params = JSON.stringify(JSON.parse(r.params), null, 2);
          } catch {}
          say(`  params:\n${clean(params).split('\n').map((l) => `    ${l}`).join('\n')}`);
        }
        say();
      }
      if (!flags.full) say('`partners setups --full` also prints each setup’s parameters.');
      return;
    }

    if (action === 'pending') {
      const rows = query(
        `SELECT e.id, e.prompt_id, e.model_id, e.setup_id, e.partner_id, e.created_at, e.proof, p.credit_platform, p.credit_handle, s.params, s.effort
         FROM entries e LEFT JOIN partners p ON p.id = e.partner_id LEFT JOIN partner_setups s ON s.id = e.setup_id
         WHERE e.partner_id IS NOT NULL AND e.status = 'pending' ORDER BY e.setup_id, e.prompt_id`,
      );
      if (!rows.length) return say('No partner drawings are waiting.');
      const bySetup = new Map();
      for (const r of rows) bySetup.set(r.setup_id, [...(bySetup.get(r.setup_id) ?? []), r]);
      for (const [setup, list] of bySetup) {
        const f = list[0];
        say(`── setup ${setup ?? '(none)'}  ${list.length} waiting  ${f.credit_handle ? credit(f) : 'no partner'}  ${madeWith(f.params)}${line(f.model_id ?? '?')}, effort ${line(f.effort ?? '?')}`);
        // Signed: made on GitHub by our workflow, which the site checked when it was sent. The model is not the sender's word.
        const runOf = (r) => {
          try {
            return JSON.parse(r.proof).run;
          } catch {
            return null;
          }
        };
        for (const r of list) say(`  ${r.id}  ${pad(line(r.prompt_id), 20)} ${when(r.created_at)}${r.proof ? `  signed  ${line(runOf(r) ?? '')}` : ''}`);
        if (list.some((r) => !r.proof)) say(`  ${list.every((r) => !r.proof) ? 'None' : 'Not all'} of these are signed: the model is the sender's word for it.`);
        say(`  \`show <id>\` saves a drawing's SVG to .cache/arena/<id>.svg to look at.`);
        if (setup) {
          say(`  then:   npm run arena -- partners live ${setup}${onThisDatabase}`);
          say(`     or:  npm run arena -- partners reject ${setup} --note "<why>"${onThisDatabase}`);
        }
        say();
      }
      return;
    }

    if (action === 'live' || action === 'reject') {
      if (!id) fail('Give a setup id from `partners pending`.');
      if (action === 'reject' && !flags.note) fail('Give the reason: partners reject <setup-id> --note "<why>"');
      const [setup] = query(`SELECT id FROM partner_setups WHERE id = ${q(id)}`);
      if (!setup) fail('No setup with that id. `partners setups` lists them.');
      const [{ n }] = query(`SELECT COUNT(*) AS n FROM entries WHERE setup_id = ${q(id)} AND status = 'pending'`);
      if (!n) return say('Nothing of that setup is waiting.');
      const status = action === 'live' ? 'live' : 'rejected';
      run([
        `UPDATE entries SET status = ${q(status)}, reviewed_at = ${q(now())}${flags.note ? `, review_note = ${q(flags.note)}` : ''} WHERE setup_id = ${q(id)} AND status = 'pending';`,
      ]);
      return say(
        action === 'live'
          ? `${n} ${n === 1 ? 'drawing' : 'drawings'} of setup ${id} ${n === 1 ? 'is' : 'are'} live. They start appearing in matchups within a minute.`
          : `Rejected ${n} ${n === 1 ? 'drawing' : 'drawings'} of setup ${id}.`,
      );
    }

    if (action) fail('Usage: partners [--all] | partners approve|decline <id> [--note "<why>"] | partners off|on <id> | partners setups [<partner-id>] [--full] | partners pending | partners live <setup-id> | partners reject <setup-id> --note "<why>"');

    const rows = query(
      `SELECT id, created_at, provider, subject, email, email_verified, name, discord_handle, credit_platform, credit_handle, setup, links, status, note, decided_at, key_hash IS NOT NULL AS has_key, key_issued_at, last_used_at,
         (SELECT COUNT(*) FROM entries e WHERE e.partner_id = partners.id) AS drawings
       FROM partners ${flags.all ? '' : `WHERE status = 'pending'`} ORDER BY created_at`,
    );
    if (!rows.length) return say(flags.all ? 'No partners.' : 'No partner applications are waiting. `partners --all` lists the decided ones.');
    const block = (label, text) => say(`  ${pad(label, 10)}${clean(text).split('\n').join(`\n  ${' '.repeat(10)}`)}`);
    for (const r of rows) {
      const email = r.email ? `${line(r.email)}${r.email_verified ? ' (verified)' : ' (unverified)'}` : 'no email';
      const decided = r.status === 'pending' ? 'pending' : `${r.status} ${when(r.decided_at)}`;
      say(`── ${r.id}  ${when(r.created_at)}  ${decided}`);
      block('From', `${line(r.name ?? '?')} via ${r.provider}${r.discord_handle ? ` (${line(r.discord_handle)}, Discord user ID ${line(r.subject)})` : ''}, ${email}`);
      block('Credit', credit(r));
      if (r.setup) block('Runs', r.setup);
      block('Sent', `${r.drawings} ${r.drawings === 1 ? 'drawing' : 'drawings'}`);
      if (r.links) block('Links', r.links);
      if (r.status === 'approved' || r.status === 'suspended') {
        block('Key', r.has_key ? `issued ${when(r.key_issued_at)}, ${r.last_used_at ? `last used ${when(r.last_used_at)}` : 'never used'}` : 'not collected yet');
      }
      if (r.note) block('Note', r.note);
      if (r.status === 'pending') say(`  then:     npm run arena -- partners approve ${r.id}${onThisDatabase}   (or decline)`);
      say();
    }
  },

  pending() {
    const rows = query(
      `SELECT e.id, e.created_at, e.prompt_id, e.model_id, e.model_claim, e.credit_platform, e.credit_handle, e.post_url,
              e.partner_id IS NOT NULL AS partner, LENGTH(e.svg) AS size
       FROM entries e WHERE e.status = 'pending' ORDER BY e.created_at`,
    );
    if (!rows.length) say('Nothing is waiting for review.');
    for (const r of rows) {
      const model = r.model_id ?? `"${r.model_claim}" (not listed: approve with --model)`;
      // +post: paired with an X post. +partner: sent by a partner.
      const tags = `${r.post_url ? ' +post' : ''}${r.partner ? ' +partner' : ''}`;
      const by = `${r.credit_handle ? `${r.credit_platform}:${r.credit_handle}` : 'no credit'}${tags}`;
      say(`${r.id}  ${r.created_at.slice(0, 16).replace('T', ' ')}  ${pad(line(r.prompt_id), 16)} ${pad(line(model), 44)} ${pad(line(by), 26)} ${Math.ceil(r.size / 1024)} KB`);
    }
  },

  show() {
    const [e] = query(`SELECT * FROM entries WHERE id = ${q(entryId(rest[0]))}`);
    if (!e) fail('No drawing with that id.');
    mkdirSync(CACHE, { recursive: true });
    const file = join(CACHE, `${e.id}.svg`);
    writeFileSync(file, e.svg);
    say(`Status:  ${line(e.status)} (${line(e.source)})`);
    say(`Prompt:  ${line(e.prompt_id)}`);
    say(`Model:   ${line(e.model_id ?? `"${e.model_claim}" (not listed)`)}`);
    say(`Credit:  ${e.credit_handle ? line(`${e.credit_platform} ${e.credit_handle}${e.credit_user_id ? ` (${e.credit_user_id})` : ''}`) : 'none'}`);
    if (e.post_url) say(`Checked: ${e.post_checked_at ? `code draws the post's picture (${percent(e.post_changed)} differs), ${e.post_checked_at.slice(0, 10)}` : 'not checked against the post'}`);
    if (e.post_url) say(`X post:  ${line(e.post_url)}${e.post_text === null ? ' (words not fetched yet)' : `\n         ${line(`${e.post_author} (@${e.post_handle}), ${e.post_date}: ${e.post_text}`)}`}`);
    if (e.partner_id) {
      const [p] = query(`SELECT credit_platform, credit_handle FROM partners WHERE id = ${q(e.partner_id)}`);
      say(`Partner: ${line(e.partner_id)}${p ? ` (${line(`${p.credit_platform}:${p.credit_handle}`)})` : ''}`);
    }
    if (e.setup_id) {
      const [su] = query(`SELECT model_id, effort FROM partner_setups WHERE id = ${q(e.setup_id)}`);
      say(`Setup:   ${line(e.setup_id)}${su ? line(` (${su.model_id}, effort ${su.effort})`) : ''}; \`partners setups --full\` has the rest`);
    }
    if (e.run) {
      let ran = null;
      try {
        ran = JSON.parse(e.run);
      } catch {}
      if (ran) say(line(`Ran:     ${ran.ranAt ?? 'time not given'}${ran.durationSeconds ? `, ${ran.durationSeconds}s` : ''}${ran.tokens ? `, ${ran.tokens} tokens` : ''}${ran.log ? `, session log of ${String(ran.log).length} characters in the run column` : ''}`));
    }
    say(`Sent:    ${line(e.created_at)}`);
    if (e.review_note) say(`Note:    ${line(e.review_note)}`);
    say(`Drawing: ${file}`);
  },

  async approve() {
    const id = entryId(rest[0]);
    const [e] = query(`SELECT status, model_id, model_claim, post_url, post_text, svg FROM entries WHERE id = ${q(id)}`);
    if (!e) fail('No drawing with that id.');
    const model = flags.model ? slug(flags.model, 'the model') : e.model_id;
    if (!model) fail(`The submitter named "${line(e.model_claim)}", which isn't a listed model. Add it with \`model add\`, then approve with --model <id>.`);
    if (!query(`SELECT id FROM models WHERE id = ${q(model)}`).length) fail(`There is no model ${model}. Add it with \`model add\` first.`);
    // A submitter's post link is only a link until now: fetch what it says,
    // and make sure the code they sent draws the picture it shows.
    const found = e.post_url && e.post_text === null ? await lookUp(e.post_url) : null;
    const check = found ? await checkAgainstPost(e.svg, found) : null;
    run([
      `UPDATE entries SET status = 'live', model_id = ${q(model)}, reviewed_at = ${q(now())} WHERE id = ${q(id)};`,
      ...(found ? [postUpdate(id, found, check)] : []),
    ]);
    say(`${id} is in the arena as ${model}. It starts appearing in matchups within a minute.`);
    if (found) say(`Its X post by @${line(found.handle)} will show under it once the model is revealed.\n${checkedLine(check)}`);
  },

  reject() {
    const id = entryId(rest[0]);
    run([`UPDATE entries SET status = 'rejected', reviewed_at = ${q(now())}, review_note = ${q(flags.note)} WHERE id = ${q(id)} AND status = 'pending';`]);
    say(`Rejected ${id}.`);
  },

  async post() {
    const id = entryId(rest[0]);
    const [e] = query(`SELECT svg FROM entries WHERE id = ${q(id)}`);
    if (!e) fail('No drawing with that id.');
    if (rest[1] === 'none') {
      run([`UPDATE entries SET post_url = NULL, post_id = NULL, post_text = NULL, post_author = NULL, post_handle = NULL, post_date = NULL, post_checked_at = NULL, post_changed = NULL WHERE id = ${q(id)};`]);
      return say(`Removed the X post from ${id}. Its credit is unchanged.`);
    }
    const found = await lookUp(rest[1] ?? fail('Usage: post <id> <x-post-url>'));
    const check = await checkAgainstPost(e.svg, found);
    run([postUpdate(id, found, check)]);
    say(`${id} now shows the post by ${line(found.author)} (@${line(found.handle)}), ${line(found.date)}:\n  ${found.text.replace(/\n/g, '\n  ')}\n${checkedLine(check)}`);
  },

  async check() {
    const id = entryId(rest[0]);
    const [e] = query(`SELECT svg, post_id, post_url FROM entries WHERE id = ${q(id)}`);
    if (!e) fail('No drawing with that id.');
    if (!e.post_id) fail('That drawing has no X post to check against.');
    if (flags.unchecked) fail('`check` is the check; drop --unchecked.');
    const result = await comparePost(e.svg, { id: e.post_id });
    if (!result.matches) {
      run([`UPDATE entries SET post_checked_at = NULL, post_changed = NULL WHERE id = ${q(id)};`]);
      fail(`${result.why}\n${id} is now marked as not checked. \`post ${id} none\` removes the post; \`retire ${id}\` takes the drawing out.`);
    }
    run([`UPDATE entries SET post_checked_at = ${q(now())}, post_changed = ${real(result.changed)} WHERE id = ${q(id)};`]);
    say(checkedLine(result));
  },

  retire() {
    const id = entryId(rest[0]);
    run([`UPDATE entries SET status = 'retired', reviewed_at = ${q(now())} WHERE id = ${q(id)} AND status = 'live';`]);
    say(`${id} is out of the arena. Votes it already received still count.`);
  },

  recount() {
    run(RECOUNT);
    say(`Rebuilt vote totals from ${query(`SELECT value FROM meta WHERE key = 'votes_total'`)[0].value} counted votes.`);
  },

  round() {
    const [action] = rest;
    const meta = Object.fromEntries(query(`SELECT key, value FROM meta WHERE key IN ('round_pending', 'round_from')`).map((r) => [r.key, r.value]));
    if (action === 'start') {
      const at = flags.at ? new Date(flags.at) : new Date();
      if (Number.isNaN(at.getTime())) fail(`"${flags.at}" isn't a time.`);
      run([`INSERT INTO meta (key, value) VALUES ('round_pending', ${q(at.toISOString())}) ON CONFLICT (key) DO UPDATE SET value = excluded.value;`]);
      say(`A new round starts from ${at.toISOString()}. Its votes replace the older ones once they reach ${ROUND_VOTES}, with ${ROUND_VOTES_PER_MODEL} for every model; the cron checks every 10 minutes.`);
    } else if (action === 'now') {
      const since = flags.at ? new Date(flags.at).toISOString() : meta.round_pending;
      if (!since) fail('No round is waiting: `round start` first, or `round now --at <time>`.');
      run([
        `INSERT INTO meta (key, value) VALUES ('round_from', ${q(since)}) ON CONFLICT (key) DO UPDATE SET value = excluded.value;`,
        `DELETE FROM meta WHERE key = 'round_pending';`,
        ...RECOUNT,
      ]);
      say(`Only votes from ${since} on count now: ${query(`SELECT value FROM meta WHERE key = 'votes_total'`)[0].value} of them.`);
    } else if (action === 'cancel') {
      run([`DELETE FROM meta WHERE key = 'round_pending';`]);
      say('No round is waiting now.');
    } else {
      say(meta.round_from ? `Votes count from ${meta.round_from} on.` : 'Every counted vote counts: no round has switched yet.');
      if (!meta.round_pending) return say('No new round is waiting.');
      const [p] = query(PROGRESS.replaceAll('?1', q(meta.round_pending)));
      say(`Waiting since ${meta.round_pending}: ${p.votes} of ${ROUND_VOTES} votes, the fewest for a model ${p.fewest ?? 0} of ${ROUND_VOTES_PER_MODEL} (${p.models} models).`);
    }
  },

  audit() {
    const days = Math.min(Math.max(Number(flags.days) || 7, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const votes = query(
      `SELECT voter_id, ip_hash, net_hash, left_model, right_model, outcome, think_ms, counted, created_at
       FROM votes WHERE created_at >= ${q(since)}`,
    );
    const names = Object.fromEntries(query(`SELECT id, name FROM models`).map((m) => [m.id, m.name]));
    const voters = new Set(votes.map((v) => v.voter_id)).size;
    const uncounted = votes.filter((v) => Number(v.counted) !== 1).length;
    say(
      `${database} database: ${votes.length} ${votes.length === 1 ? 'vote' : 'votes'} from ${voters} ${voters === 1 ? 'voter' : 'voters'} in the last ${days} ${days === 1 ? 'day' : 'days'}; ${uncounted} already uncounted.`,
    );
    const found = findings(votes, { names });
    if (!found.length) return say('Nothing stands out.');
    for (const f of found) {
      say(`\n── ${f.kind}: ${f.target} ${line(f.key)}  (${f.votes} counted ${f.votes === 1 ? 'vote' : 'votes'})`);
      say(`   ${line(f.detail)}`);
      say(`   npm run arena -- void ${f.target} ${line(f.key)} --note "${VOID_NOTES[f.kind]}"${onThisDatabase}`);
    }
    say('\nThese are reasons to look, not verdicts: a shared office or a quick voter can trip them. Voiding keeps the votes and can be undone with `unvoid`.');
  },

  void() {
    const { kind, key } = voidTarget('void <voter|address|network> <key> --note "<why>"');
    if (!flags.note) fail('Say why, with --note "<why>". It is kept with the votes.');
    const at = now();
    let statements;
    try {
      statements = voidStatements(kind, key, flags.note, at);
    } catch (error) {
      fail(error.message);
    }
    run(statements);
    const out = query(`SELECT COUNT(*) AS n FROM votes WHERE ${COLUMNS[kind]} = ${q(key)} AND voided_at = ${q(at)}`)[0].n;
    say(`Took ${out} ${out === 1 ? 'vote' : 'votes'} from ${kind} ${key} out of the count. ${countedVotes()} votes are counted now.`);
    say('Its later votes will be stored but not counted. The leaderboard refits the next time it is read.');
    say(`To undo: npm run arena -- unvoid ${kind} ${key}${onThisDatabase}`);
  },

  unvoid() {
    const { kind, key } = voidTarget('unvoid <voter|address|network> <key>');
    let statements;
    try {
      statements = unvoidStatements(kind, key);
    } catch (error) {
      fail(error.message);
    }
    const [was] = query(`SELECT (SELECT COUNT(*) FROM votes WHERE counted = 1) AS counted, (SELECT COUNT(*) FROM blocks WHERE key = ${q(key)} AND kind = ${q(kind)}) AS blocked`);
    run(statements);
    const counted = countedVotes();
    const back = counted - was.counted;
    say(`${was.blocked ? `Unblocked ${kind} ${key}` : `${kind} ${key} wasn't blocked`}. ${back} ${back === 1 ? 'vote counts' : 'votes count'} again; ${counted} votes are counted now.`);
  },

  voids() {
    const rows = query(`SELECT kind, key, votes, created_at, note FROM blocks ORDER BY created_at`);
    if (!rows.length) say('Nothing is voided.');
    for (const r of rows) {
      say(`${pad(line(r.kind), 8)} ${line(r.key)}  ${String(r.votes).padStart(6)} ${r.votes === 1 ? 'vote ' : 'votes'}  ${r.created_at.slice(0, 16).replace('T', ' ')}  ${line(r.note)}`);
    }
  },

  traffic() {
    const days = Math.min(Math.max(Number(flags.days) || 14, 1), 365);
    const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const total = (rows) => rows.reduce((sum, r) => sum + r.views, 0);
    const byDay = query(`SELECT day, SUM(views) AS views FROM page_views WHERE day >= ${q(since)} GROUP BY day ORDER BY day`);
    if (!byDay.length) return say(`No page views in the last ${days} days.`);
    const peak = Math.max(...byDay.map((r) => r.views));
    say(`${total(byDay)} page views in the last ${days} days\n`);
    for (const r of byDay) say(`  ${r.day}  ${String(r.views).padStart(6)}  ${'█'.repeat(Math.round((r.views / peak) * 30))}`);
    say('\nPages');
    for (const r of query(`SELECT path, SUM(views) AS views FROM page_views WHERE day >= ${q(since)} GROUP BY path ORDER BY views DESC`)) {
      say(`  ${pad(line(r.path), 16)} ${String(r.views).padStart(6)}`);
    }
    const sites = query(
      `SELECT referrer, SUM(views) AS views FROM page_views WHERE day >= ${q(since)} AND referrer != '' GROUP BY referrer ORDER BY views DESC LIMIT 15`,
    );
    if (sites.length) say('\nSent by');
    for (const r of sites) say(`  ${pad(line(r.referrer), 32)} ${String(r.views).padStart(6)}`);
  },

  async seed() {
    if (flags.remote) fail('`seed` writes made-up models and votes. It only runs on the local database.');
    const fixtures = await import('./fixtures.mjs');
    const live = fixtures.entries().map((e) => ({ ...e, id: newId() }));
    const statements = [
      `DELETE FROM criteria_votes; DELETE FROM votes; DELETE FROM matchups; DELETE FROM pair_counts; DELETE FROM ratings; DELETE FROM entries; DELETE FROM prompts; DELETE FROM models;`,
      ...fixtures.models.map(modelUpsert),
      ...fixtures.prompts.map(promptUpsert),
      ...live.map((e) => entryInsert({ ...e, status: 'live' })),
      ...fixtures.pending().map((e) => entryInsert({ ...e, status: 'pending', source: 'community' })),
    ];
    const votes = fixtures.simulateVotes(live);
    const started = Date.now() - votes.length * 40_000;
    for (let i = 0; i < votes.length; i += 100) {
      const rows = votes.slice(i, i + 100).map((v, k) => {
        const n = i + k;
        const at = new Date(started + n * 40_000).toISOString();
        return `(${q(`seed-${n}`)}, ${q(v.prompt)}, ${q(v.leftEntry)}, ${q(v.rightEntry)}, ${q(v.leftModel)}, ${q(v.rightModel)}, ${q(v.outcome)}, ${q(`seed-voter-${n % 180}`)}, 'seed', ${v.thinkMs}, ${q(at)})`;
      });
      statements.push(
        `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, created_at) VALUES ${rows.join(',')};`,
      );
    }
    // Some of those votes come with judgments by criterion, for the leaderboard's second chart.
    const { criteria } = await import('../bench.config.mjs');
    const judged = fixtures.simulateCriteria(votes, criteria);
    for (let i = 0; i < judged.length; i += 200) {
      const rows = judged.slice(i, i + 200).map((j) => `(${q(`seed-${j.vote}`)}, ${q(j.criterion)}, ${q(j.outcome)}, ${q(new Date(started + j.vote * 40_000).toISOString())})`);
      statements.push(`INSERT INTO criteria_votes (matchup_id, criterion, outcome, created_at) VALUES ${rows.join(',')};`);
    }
    run([...statements, ...RECOUNT]);
    say(`Seeded ${fixtures.models.length} made-up models, ${live.length} drawings, ${votes.length} simulated votes and ${judged.length} judgments by criterion.`);
  },
};

if (!commands[command]) fail(`Unknown command "${command}". The commands are listed at the top of scripts/arena.mjs.`);
await commands[command]();
await matcher?.close();
