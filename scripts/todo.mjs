// The /dash to-do (the outreach table): the credit asks to the labs, the
// sponsor pitches, the letters, posts and notes to named people at each lab,
// and anything else on the desk. One row is one way of reaching one party
// (a form, a program, or a person on one channel); every message out or in is
// kept as a touch. A Claude Code session working on a row says so here, and
// /dash shows it the way the Claude app shows a session: working on it,
// waiting for the owner to approve a send or a submit, or asking them a question.
// The owner answers in the session; the session then moves the row on.
//
//   npm run todo                                   every row, where it stands, and any session on it
//   npm run todo -- <id>                           one row in full, with its touches
//   npm run todo -- <id> working --session <name>  a session has started on it
//   npm run todo -- <id> approval "<what, where>"  ready to send or submit: waits for the owner's OK
//   npm run todo -- <id> question "<question>"     a question only the owner can answer
//   npm run todo -- <id> done                      the session is finished with it
//   npm run todo -- <id> status <status>           todo, sent, replied, talking, granted, declined or parked
//   npm run todo -- <id> next "<next step>"        what's next while it's still to do
//   npm run todo -- add <id> "<title>" --lab <who>  a new row; takes --next, --due, --url, --file, --ask,
//                                                  and for a person --person, --role, --channel, --address, --wave
//   npm run todo -- touch <id> out|in "<summary>"  a message went out or came in; takes --channel, --ref
//                                                  (a letter's fingerprint, a mail id or a post URL), --at
//   npm run todo -- sync                           unread replies in the vectorbench.ai mailbox, onto their rows
//   npm run todo -- import [file]                  a row per person and channel from outreach/labs/people.json
//
// Any of them takes --note "<who it went to, what they said>", --due
// YYYY-MM-DD and --session <name>. Marking it sent stamps sent_at and puts a
// follow-up a week on, unless --due says otherwise (as /dash does). A touch
// out on a row still to do marks it sent the same way; a touch in marks it
// replied and brings it back to the list today.
//
// It reads and writes the live database; --local uses Wrangler's local one.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clean, line } from './terminal.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const STATUSES = ['todo', 'sent', 'replied', 'talking', 'granted', 'declined', 'parked'];
export const CHANNELS = ['email', 'x', 'linkedin', 'form', 'program'];
export const AGENT = { working: 'In progress', approval: 'Awaiting approval', question: 'Claude asks' };
const FOLLOW_UP_DAYS = 7;
const ID = /^[0-9a-z-]{2,60}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}$/i;
// Still out: waiting on them, or on us.
const OPEN = ['todo', 'sent', 'replied', 'talking'];

const quote = (value) => (value == null ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const cut = (value, max = 1000) => (value === undefined || value === null || value === '' ? null : String(value).slice(0, max));

export function parse(argv) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--local' || argv[i] === '--all') flags[argv[i].slice(2)] = true;
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else words.push(argv[i]);
  }
  const [id, command, ...rest] = words;
  return { id, command, text: rest.join(' ').trim(), flags };
}

/** What's wrong with the person fields (--person, --role, --channel, --address, --wave), if anything. */
function personError(flags) {
  if (cut(flags.channel) !== null && !CHANNELS.includes(flags.channel)) return new Error(`A channel is one of ${CHANNELS.join(', ')}.`);
  if (cut(flags.wave) !== null && !/^\d{1,3}$/.test(String(flags.wave))) return new Error('A wave is a whole number.');
  if (flags.channel === 'email' && flags.address && !EMAIL.test(flags.address)) return new Error('An email row’s --address is one plain email address.');
  return null;
}

/** The INSERT for `add <id> "<title>"`, or an Error. New rows go after the others. */
export function insert({ command: id, text: title, flags }, at = Date.now()) {
  if (!ID.test(id ?? '')) return new Error(`"${id}" isn't a to-do id: lowercase letters, digits and dashes.`);
  if (!title) return new Error('Give the row a title.');
  if (!flags.lab) return new Error('Say who it is with or for: --lab "<who>".');
  if (flags.due !== undefined && !DATE.test(flags.due)) return new Error('A date is YYYY-MM-DD.');
  const wrong = personError(flags);
  if (wrong) return wrong;
  const now = new Date(at).toISOString();
  const columns = ['id', 'lab', 'title', 'url', 'file', 'ask', 'next', 'sort', 'due', 'updated_at'];
  const values = [
    quote(id), quote(cut(flags.lab)), quote(cut(title)), quote(cut(flags.url)), quote(cut(flags.file)), quote(cut(flags.ask, 3000)), quote(cut(flags.next)),
    '(SELECT COALESCE(MAX(sort), 0) + 1 FROM outreach)', quote(cut(flags.due)), quote(now),
  ];
  // Only what's given, so a row without a person is written as it always was.
  for (const key of ['person', 'role', 'channel', 'address']) {
    if (cut(flags[key]) !== null) (columns.push(key), values.push(quote(cut(flags[key], 300))));
  }
  if (cut(flags.wave) !== null) (columns.push('wave'), values.push(String(Number(flags.wave))));
  return `INSERT INTO outreach (${columns.join(', ')}) VALUES (${values.join(', ')})`;
}

/** The UPDATE a command makes, or an Error saying what's wrong with it. */
export function update({ id, command, text, flags }, at = Date.now()) {
  if (!ID.test(id ?? '')) return new Error(`"${id}" isn't a to-do id.`);
  const now = new Date(at).toISOString();
  const sets = [];
  const set = (column, value) => sets.push(`${column} = ${value}`);
  if (command === 'working') {
    set('agent', quote('working'));
    set('agent_ask', 'NULL');
  } else if (command === 'approval' || command === 'question') {
    if (!text) return new Error(command === 'approval' ? 'Say what would be sent or submitted, and where.' : 'Give the question.');
    set('agent', quote(command));
    set('agent_ask', quote(text.slice(0, 1000)));
  } else if (command === 'done') {
    set('agent', 'NULL');
    set('agent_ask', 'NULL');
  } else if (command === 'status') {
    if (!STATUSES.includes(text)) return new Error(`A status is one of ${STATUSES.join(', ')}.`);
    set('status', quote(text));
    if (text === 'sent') {
      // Only the first time it's marked sent, as /dash does.
      set('sent_at', `CASE WHEN status = 'sent' THEN sent_at ELSE ${quote(now)} END`);
      if (!flags.due) set('due', `CASE WHEN status = 'sent' THEN due ELSE ${quote(day(at + FOLLOW_UP_DAYS * 86400000))} END`);
    }
    if ((text === 'granted' || text === 'declined') && !flags.due) set('due', 'NULL');
  } else if (command === 'next') {
    if (!text) return new Error('Give the next step.');
    set('next', quote(text.slice(0, 1000)));
  } else if (command !== undefined) {
    return new Error(`No command "${command}": working, approval, question, done, status or next.`);
  }
  if (flags.note !== undefined) set('note', quote(String(flags.note).trim().slice(0, 1000) || null));
  if (flags.due !== undefined) {
    if (flags.due !== '' && !DATE.test(flags.due)) return new Error('A date is YYYY-MM-DD.');
    set('due', quote(flags.due || null));
  }
  if (flags.session !== undefined) set('agent_session', quote(String(flags.session).slice(0, 80) || null));
  const wrong = personError(flags);
  if (wrong) return wrong;
  for (const key of ['person', 'role', 'channel', 'address']) if (flags[key] !== undefined) set(key, quote(cut(flags[key], 300)));
  if (flags.wave !== undefined) set('wave', cut(flags.wave) === null ? 'NULL' : String(Number(flags.wave)));
  if (['working', 'approval', 'question', 'done'].includes(command)) set('agent_at', quote(now));
  if (!sets.length) return null;
  set('updated_at', quote(now));
  return `UPDATE outreach SET ${sets.join(', ')} WHERE id = ${quote(id)}`;
}

/**
 * The two statements for `touch <id> out|in "<summary>"`: the touch itself, and
 * where the row goes. Out on a row still to do marks it sent with a follow-up a
 * week on; out on a row already out moves the follow-up a week on. In marks it
 * replied (never back from talking or granted) and due today, so it comes back
 * to the list. --due sets the date instead; --at dates the touch itself.
 */
export function touch({ command: id, text, flags }, at = Date.now()) {
  if (!ID.test(id ?? '')) return new Error(`"${id}" isn't a to-do id.`);
  const found = /^(out|in)(?:\s+([\s\S]*))?$/.exec(text ?? '');
  if (!found) return new Error('Say out or in, then what it was: touch <id> out "Letter on launch-day access".');
  const [, direction] = found;
  const summary = (found[2] ?? '').trim();
  if (!summary) return new Error('Say what went out or came in, in a few words.');
  if (flags.channel !== undefined && !CHANNELS.includes(flags.channel)) return new Error(`A channel is one of ${CHANNELS.join(', ')}.`);
  if (flags.due !== undefined && flags.due !== '' && !DATE.test(flags.due)) return new Error('A date is YYYY-MM-DD.');
  let when = at;
  if (flags.at !== undefined) {
    when = Date.parse(flags.at);
    if (!/^\d{4}-\d{2}-\d{2}/.test(flags.at) || Number.isNaN(when)) return new Error('--at is a date or a time, like 2026-12-19 or 2026-12-19T15:30:00Z.');
  }
  const now = new Date(at).toISOString();
  const touched = new Date(when).toISOString();
  const channel = flags.channel ? quote(flags.channel) : `(SELECT channel FROM outreach WHERE id = ${quote(id)})`;
  const add = `INSERT INTO outreach_touches (row_id, at, direction, channel, summary, ref) VALUES (${[
    quote(id), quote(touched), quote(direction), channel, quote(cut(summary, 500)), quote(cut(flags.ref, 300)),
  ].join(', ')})`;
  const sets = [];
  if (direction === 'out') {
    sets.push(`status = CASE WHEN status = 'todo' THEN 'sent' ELSE status END`);
    sets.push(`sent_at = CASE WHEN status = 'todo' THEN ${quote(touched)} ELSE sent_at END`);
    if (flags.due === undefined) sets.push(`due = CASE WHEN status IN (${OPEN.map(quote).join(', ')}) THEN ${quote(day(when + FOLLOW_UP_DAYS * 86400000))} ELSE due END`);
  } else {
    sets.push(`status = CASE WHEN status IN ('replied', 'talking', 'granted') THEN status ELSE 'replied' END`);
    if (flags.due === undefined) sets.push(`due = CASE WHEN status = 'granted' OR (due IS NOT NULL AND due <= ${quote(day(at))}) THEN due ELSE ${quote(day(at))} END`);
  }
  if (flags.due !== undefined) sets.push(`due = ${quote(flags.due || null)}`);
  if (flags.note !== undefined) sets.push(`note = ${quote(String(flags.note).trim().slice(0, 1000) || null)}`);
  sets.push(`updated_at = ${quote(now)}`);
  return [add, `UPDATE outreach SET ${sets.join(', ')} WHERE id = ${quote(id)}`];
}

// Addresses many people share: a sender there says nothing about which lab it is.
const SHARED_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'aol.com']);
const lower = (s) => String(s ?? '').trim().toLowerCase();
const domainOf = (address) => address.slice(address.lastIndexOf('@') + 1);

/**
 * Which rows each message answers. A sender whose address is a row's address
 * matches it; one who only shares the domain is "possibly" that party, for a
 * person to look at, and changes nothing.
 */
export function matchMail(messages, rows) {
  const written = rows.filter((r) => EMAIL.test(r.address ?? ''));
  const matches = [];
  const possibly = [];
  for (const message of messages) {
    const from = lower(message.from_address || message.envelope_from);
    if (!EMAIL.test(from)) continue;
    const exact = written.filter((r) => lower(r.address) === from);
    if (exact.length) {
      for (const row of exact) matches.push({ row, message });
      continue;
    }
    const domain = domainOf(from);
    if (SHARED_DOMAINS.has(domain)) continue;
    for (const row of written) if (domainOf(lower(row.address)) === domain) possibly.push({ row, message });
  }
  return { matches, possibly };
}

/** The statements that record each matched message as a touch in, skipping any already recorded (`<row id> <mail id>`). */
export function replies(matches, recorded, at = Date.now()) {
  return matches
    .filter(({ row, message }) => !recorded.has(`${row.id} ${message.id}`))
    .map(({ row, message }) => {
      const summary = `Email: ${line(message.subject || '(no subject)').slice(0, 200)}`;
      const sql = touch({ command: row.id, text: `in ${summary}`, flags: { channel: 'email', ref: message.id, at: message.received_at } }, at);
      return { row, message, sql };
    });
}

const slug = (s) =>
  String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
const TITLE = { email: 'Email to', x: 'X message to', linkedin: 'LinkedIn note to', form: 'Form for', program: 'Program application for' };
const NEXT = {
  email: 'Get the letter approved, send it with npm run outreach -- letter, then npm run todo -- touch <id> out.',
  x: 'Post or message from @VectorBench, then npm run todo -- touch <id> out with the post URL as --ref.',
  linkedin: 'Yours: send the note on LinkedIn (it is on /dash to copy), then mark it sent.',
  form: 'Fill in the form, then npm run todo -- touch <id> out.',
  program: 'Apply, then npm run todo -- touch <id> out.',
};

/** A person's channels, whichever way people.json writes them: { email: "…", x: {…} } or [{ channel, address }]. */
function channelsOf(person) {
  const out = [];
  const take = (name, value) => {
    const v = value && typeof value === 'object' ? value : { address: value };
    out.push({
      channel: lower(name),
      address: v.address ?? v.handle ?? v.url ?? v.value ?? null,
      url: v.url ?? null,
      draft: v.draft ?? v.text ?? null,
      file: v.file ?? null,
      usable: v.usable !== false && v.skip !== true,
    });
  };
  const raw = person.channels;
  if (Array.isArray(raw)) for (const c of raw) typeof c === 'string' ? take(c, person[c]) : take(c?.channel ?? c?.type ?? c?.kind, c ?? {});
  else if (raw && typeof raw === 'object') for (const [name, value] of Object.entries(raw)) take(name, value);
  return out;
}

/**
 * The rows `import` adds from people.json: one per person and usable channel,
 * id <lab>-<surname>-<channel>, never one that exists. `existing` maps each
 * id there is to its person (a Set will do), so a second person with the same
 * surname gets the whole name instead. `read(path)` gives a draft file's text,
 * copied into a LinkedIn row's ask so /dash can offer it.
 */
export function importRows(labs, existing, at = Date.now(), read = () => null) {
  if (!Array.isArray(labs)) throw new Error('people.json should be an array of labs, each with its people.');
  const add = [];
  const skipped = [];
  const taken = new Map(existing instanceof Map ? existing : [...existing].map((id) => [id, null]));
  for (const lab of labs) {
    const party = lab?.name ?? lab?.lab;
    if (!party) continue;
    const prefix = slug(lab.slug ?? lab.id ?? party).slice(0, 24);
    for (const person of lab.people ?? []) {
      if (!person?.name) continue;
      for (const c of channelsOf(person)) {
        let address = c.address == null ? '' : String(c.address).trim();
        let url = c.url;
        if (c.channel === 'x' && address) {
          const handle = (/(?:x|twitter)\.com\/@?([A-Za-z0-9_]{1,15})/i.exec(address) ?? /^@?([A-Za-z0-9_]{1,15})$/.exec(address))?.[1];
          address = handle ? `@${handle}` : '';
          url = handle ? `https://x.com/${handle}` : null;
        }
        if (c.channel === 'linkedin' && /^https?:\/\//.test(address)) url = address;
        const usable = CHANNELS.includes(c.channel) && c.usable && address && (c.channel !== 'email' || EMAIL.test(address));
        const base = `${prefix}-${slug(String(person.name).trim().split(/\s+/).pop())}-${c.channel}`;
        if (!usable) {
          skipped.push({ id: base, why: CHANNELS.includes(c.channel) ? 'no usable address' : `"${c.channel}" isn't a channel` });
          continue;
        }
        // Two people with one surname at a lab: the second gets the whole name.
        const other = taken.get(base) != null && taken.get(base) !== person.name;
        const id = (other ? `${prefix}-${slug(person.name)}-${c.channel}` : base).slice(0, 60).replace(/-+$/, '');
        if (taken.has(id)) {
          skipped.push({ id, why: 'already a row' });
          continue;
        }
        const file = c.file ?? person.file ?? lab.file ?? null;
        const draft = c.draft ?? (c.channel === 'linkedin' && c.file ? read(c.file) : null);
        const sql = insert({
          command: id,
          text: `${TITLE[c.channel]} ${person.name}`,
          flags: {
            lab: party, person: person.name, role: person.role, channel: c.channel, address, wave: person.wave ?? lab.wave,
            url: url ?? undefined, file: file ?? undefined, ask: draft ?? undefined, next: NEXT[c.channel].replace('<id>', id),
          },
        }, at);
        if (sql instanceof Error) {
          skipped.push({ id, why: sql.message });
          continue;
        }
        taken.set(id, person.name);
        add.push({ id, sql });
      }
    }
  }
  return { add, skipped };
}

export function describe(row, width = 20) {
  const status = row.status === 'todo' ? 'to do' : row.status;
  const when = row.status === 'todo' ? (row.due ? `due ${row.due}` : '') : ['sent', 'replied', 'talking'].includes(row.status) && row.due ? `follow up ${row.due}` : '';
  const who = [row.wave ? `w${row.wave}` : null, row.channel, row.person, row.address].filter(Boolean).map(line).join(' · ');
  const agent = row.agent ? `  ● ${AGENT[row.agent]}${row.agent_session ? ` (${row.agent_session})` : ''}${row.agent_ask ? `: ${row.agent_ask}` : ''}` : '';
  return `${row.id.padEnd(width)} ${status.padEnd(9)} ${when.padEnd(18)}${who ? ` ${who}` : ''}${agent}`.trimEnd();
}

const describeTouch = (t) => `  ${t.at.slice(0, 16).replace('T', ' ')}  ${t.direction === 'out' ? 'out' : 'in '}  ${(t.channel ?? '').padEnd(8)} ${line(t.summary)}${t.ref ? `  [${line(t.ref)}]` : ''}`;

function main() {
  const args = parse(process.argv.slice(2));
  const where = args.flags.local ? '--local' : '--remote';
  const run = (database, cwd, command) => {
    try {
      const out = execFileSync('npx', ['wrangler', 'd1', 'execute', database, where, '--json', '--command', command], {
        cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
      });
      return JSON.parse(out.slice(out.indexOf('[')))[0].results;
    } catch (error) {
      console.error(`Wrangler failed:\n${error.stderr || error.stdout || error.message}`);
      process.exit(1);
    }
  };
  const sql = (command) => run('DB', ROOT, command);
  const fail = (message) => {
    console.error(message);
    process.exit(1);
  };
  const rowOf = (id) => sql(`SELECT * FROM outreach WHERE id = ${quote(id)}`)[0];

  if (!args.id) {
    const rows = sql('SELECT * FROM outreach ORDER BY sort, id');
    const width = Math.max(20, ...rows.map((r) => r.id.length));
    for (const row of rows) console.log(describe(row, width));
    return;
  }
  if (args.id === 'add') {
    const add = insert(args);
    if (add instanceof Error) fail(add.message);
    if (rowOf(args.command)) fail(`There's already a row "${args.command}".`);
    sql(add);
    console.log(describe(rowOf(args.command)));
    return;
  }
  if (args.id === 'touch') {
    const statements = touch(args);
    if (statements instanceof Error) fail(statements.message);
    if (!rowOf(args.command)) fail(`No to-do "${args.command}". npm run todo lists them.`);
    sql(statements.join(';\n'));
    console.log(describe(rowOf(args.command)));
    const [last] = sql(`SELECT * FROM outreach_touches WHERE row_id = ${quote(args.command)} ORDER BY id DESC LIMIT 1`);
    console.log(describeTouch(last));
    return;
  }
  if (args.id === 'sync') {
    const rows = sql(`SELECT id, lab, person, address, status FROM outreach WHERE address LIKE '%@%'`);
    const messages = run('vectorbench-mail', join(ROOT, 'workers/mail'),
      `SELECT id, received_at, from_name, from_address, envelope_from, subject FROM messages ${args.flags.all ? '' : 'WHERE read_at IS NULL'} ORDER BY received_at`);
    const { matches, possibly } = matchMail(messages, rows);
    const refs = [...new Set(matches.map((m) => m.message.id))];
    const recorded = new Set(refs.length ? sql(`SELECT row_id, ref FROM outreach_touches WHERE ref IN (${refs.map(quote).join(', ')})`).map((t) => `${t.row_id} ${t.ref}`) : []);
    const fresh = replies(matches, recorded);
    for (const { sql: statements } of fresh) sql(statements.join(';\n'));
    const from = (m) => line(m.from_name ? `${m.from_name} <${m.from_address}>` : m.from_address || m.envelope_from);
    for (const { row, message } of fresh) console.log(`replied   ${row.id}  ${message.id}  ${from(message)}  ${line(message.subject ?? '(no subject)')}`);
    const maybe = new Map();
    for (const { row, message } of possibly) maybe.set(message, [...(maybe.get(message) ?? []), row.id]);
    for (const [message, ids] of maybe) console.log(`possibly  ${message.id}  ${from(message)}  ${line(message.subject ?? '(no subject)')}  (same domain as ${ids.join(', ')}; nothing changed)`);
    const already = matches.length - fresh.length;
    console.log(`${messages.length} ${args.flags.all ? '' : 'unread '}message${messages.length === 1 ? '' : 's'}: ${fresh.length} new repl${fresh.length === 1 ? 'y' : 'ies'} recorded${already ? `, ${already} already recorded` : ''}, ${maybe.size} possibly. Mail is left unread.`);
    return;
  }
  if (args.id === 'import') {
    const file = join(ROOT, args.command || 'outreach/labs/people.json');
    if (!existsSync(file)) {
      console.log(`No ${args.command || 'outreach/labs/people.json'} yet; nothing to import.`);
      return;
    }
    const existing = new Map(sql('SELECT id, person FROM outreach').map((r) => [r.id, r.person]));
    const read = (path) => {
      const full = join(ROOT, path);
      return full.startsWith(ROOT) && existsSync(full) ? readFileSync(full, 'utf8').trim() : null;
    };
    const { add, skipped } = importRows(JSON.parse(readFileSync(file, 'utf8')), existing, Date.now(), read);
    for (let i = 0; i < add.length; i += 20) sql(add.slice(i, i + 20).map((a) => a.sql).join(';\n'));
    for (const a of add) console.log(`added     ${a.id}`);
    for (const s of skipped) console.log(`skipped   ${s.id}  (${s.why})`);
    console.log(`${add.length} added, ${skipped.length} skipped.`);
    return;
  }
  const change = update(args);
  if (change instanceof Error) fail(change.message);
  if (!rowOf(args.id)) fail(`No to-do "${args.id}". npm run todo lists them.`);
  if (change) sql(change);
  const row = rowOf(args.id);
  if (change) {
    console.log(describe(row));
    return;
  }
  for (const [key, value] of Object.entries(row)) if (value != null && value !== 'null') console.log(`${key.padEnd(14)} ${clean(value)}`);
  const touches = sql(`SELECT * FROM outreach_touches WHERE row_id = ${quote(args.id)} ORDER BY at, id`);
  console.log(touches.length ? `touches (${touches.length})` : 'touches        none yet');
  for (const t of touches) console.log(describeTouch(t));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
