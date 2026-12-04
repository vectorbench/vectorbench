// The /dash to-do (the outreach table): the credit asks to the labs, the
// sponsor pitches, and anything else on the desk. A Claude Code session working on a row says so here, and
// /dash shows it the way the Claude app shows a session: working on it,
// waiting for the owner to approve a send or a submit, or asking them a question.
// The owner answers in the session; the session then moves the row on.
//
//   npm run todo                                   every row, where it stands, and any session on it
//   npm run todo -- <id>                           one row in full
//   npm run todo -- <id> working --session <name>  a session has started on it
//   npm run todo -- <id> approval "<what, where>"  ready to send or submit: waits for the owner's OK
//   npm run todo -- <id> question "<question>"     a question only the owner can answer
//   npm run todo -- <id> done                      the session is finished with it
//   npm run todo -- <id> status <status>           todo, sent, replied, granted, declined or parked
//   npm run todo -- <id> next "<next step>"        what's next while it's still to do
//   npm run todo -- add <id> "<title>" --lab <who>  a new row; takes --next, --due, --url, --file, --ask
//
// Any of them takes --note "<who it went to, what they said>", --due
// YYYY-MM-DD and --session <name>. Marking it sent stamps sent_at and puts a
// follow-up a week on, unless --due says otherwise (as /dash does).
//
// It reads and writes the live database; --local uses Wrangler's local one.

import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const STATUSES = ['todo', 'sent', 'replied', 'granted', 'declined', 'parked'];
export const AGENT = { working: 'In progress', approval: 'Awaiting approval', question: 'Claude asks' };
const FOLLOW_UP_DAYS = 7;

const quote = (value) => (value == null ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

export function parse(argv) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--local') flags.local = true;
    else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i];
    else words.push(argv[i]);
  }
  const [id, command, ...rest] = words;
  return { id, command, text: rest.join(' ').trim(), flags };
}

/** The INSERT for `add <id> "<title>"`, or an Error. New rows go after the others. */
export function insert({ command: id, text: title, flags }, at = Date.now()) {
  if (!/^[0-9a-z-]{2,60}$/.test(id ?? '')) return new Error(`"${id}" isn't a to-do id: lowercase letters, digits and dashes.`);
  if (!title) return new Error('Give the row a title.');
  if (!flags.lab) return new Error('Say who it is with or for: --lab "<who>".');
  if (flags.due !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(flags.due)) return new Error('A date is YYYY-MM-DD.');
  const now = new Date(at).toISOString();
  const cut = (value) => (value === undefined || value === '' ? null : String(value).slice(0, 1000));
  return `INSERT INTO outreach (id, lab, title, url, file, ask, next, sort, due, updated_at) VALUES (${[
    quote(id), quote(cut(flags.lab)), quote(cut(title)), quote(cut(flags.url)), quote(cut(flags.file)), quote(cut(flags.ask)), quote(cut(flags.next)),
    '(SELECT COALESCE(MAX(sort), 0) + 1 FROM outreach)', quote(cut(flags.due)), quote(now),
  ].join(', ')})`;
}

/** The UPDATE a command makes, or an Error saying what's wrong with it. */
export function update({ id, command, text, flags }, at = Date.now()) {
  if (!/^[0-9a-z-]{2,60}$/.test(id ?? '')) return new Error(`"${id}" isn't a to-do id.`);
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
    if (flags.due !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(flags.due)) return new Error('A date is YYYY-MM-DD.');
    set('due', quote(flags.due || null));
  }
  if (flags.session !== undefined) set('agent_session', quote(String(flags.session).slice(0, 80) || null));
  if (['working', 'approval', 'question', 'done'].includes(command)) set('agent_at', quote(now));
  if (!sets.length) return null;
  set('updated_at', quote(now));
  return `UPDATE outreach SET ${sets.join(', ')} WHERE id = ${quote(id)}`;
}

export function describe(row) {
  const status = row.status === 'todo' ? 'to do' : row.status;
  const when = row.status === 'todo' ? (row.due ? `due ${row.due}` : '') : (row.status === 'sent' || row.status === 'replied') && row.due ? `follow up ${row.due}` : '';
  const agent = row.agent ? `  ● ${AGENT[row.agent]}${row.agent_session ? ` (${row.agent_session})` : ''}${row.agent_ask ? `: ${row.agent_ask}` : ''}` : '';
  return `${row.id.padEnd(20)} ${status.padEnd(9)} ${when.padEnd(18)}${agent}`.trimEnd();
}

function main() {
  const args = parse(process.argv.slice(2));
  const where = args.flags.local ? '--local' : '--remote';
  const sql = (command) => {
    try {
      const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', where, '--json', '--command', command], {
        cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      return JSON.parse(out.slice(out.indexOf('[')))[0].results;
    } catch (error) {
      console.error(`Wrangler failed:\n${error.stderr || error.stdout || error.message}`);
      process.exit(1);
    }
  };
  if (!args.id) {
    for (const row of sql('SELECT * FROM outreach ORDER BY sort, id')) console.log(describe(row));
    return;
  }
  if (args.id === 'add') {
    const add = insert(args);
    if (add instanceof Error) {
      console.error(add.message);
      process.exit(1);
    }
    if (sql(`SELECT id FROM outreach WHERE id = ${quote(args.command)}`).length) {
      console.error(`There's already a row "${args.command}".`);
      process.exit(1);
    }
    sql(add);
    console.log(describe(sql(`SELECT * FROM outreach WHERE id = ${quote(args.command)}`)[0]));
    return;
  }
  const change = update(args);
  if (change instanceof Error) {
    console.error(change.message);
    process.exit(1);
  }
  if (!sql(`SELECT id FROM outreach WHERE id = ${quote(args.id)}`).length) {
    console.error(`No to-do "${args.id}". npm run todo lists them.`);
    process.exit(1);
  }
  if (change) sql(change);
  const [row] = sql(`SELECT * FROM outreach WHERE id = ${quote(args.id)}`);
  if (change) {
    console.log(describe(row));
    return;
  }
  for (const [key, value] of Object.entries(row)) if (value != null && value !== 'null') console.log(`${key.padEnd(14)} ${value}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
