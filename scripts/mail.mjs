// Reads the vectorbench.ai mailbox: the D1 database the vectorbench-mail
// Worker fills (workers/mail). Uses Wrangler's login; nothing is public.
//
//   npm run mail                 latest 20 messages (• = unread)
//   npm run mail -- unread       unread messages only
//   npm run mail -- read <id>    one message with its text body; marks it read
//   npm run mail -- raw <id>     saves the original MIME to .cache/mail/<id>.eml

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { clean, line } from './terminal.mjs';

const [command = 'list', id] = process.argv.slice(2);

function query(sql) {
  const out = execFileSync('wrangler', ['d1', 'execute', 'vectorbench-mail', '--remote', '--json', '--command', sql], {
    cwd: new URL('../workers/mail/', import.meta.url),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

function requireId() {
  if (!/^[0-9a-z]+-[0-9a-f]{8}$/.test(id ?? '')) {
    console.error('Give a message id from `npm run mail`.');
    process.exit(1);
  }
  return id;
}

// Anyone can send mail here, so nothing from a message is printed raw: the
// headers go through line() and the body through clean() (scripts/terminal.mjs),
// which stops escape sequences in them from steering the terminal.
const sender = (m) => (m.from_name ? `${m.from_name} <${m.from_address}>` : m.from_address || m.envelope_from);
const pad = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
const stripHtml = (html) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

if (command === 'list' || command === 'unread') {
  const where = command === 'unread' ? 'WHERE read_at IS NULL' : '';
  const rows = query(
    `SELECT id, received_at, envelope_to, from_name, from_address, envelope_from, subject, read_at, forward_error
     FROM messages ${where} ORDER BY received_at DESC LIMIT 20`,
  );
  if (!rows.length) console.log(command === 'unread' ? 'No unread mail.' : 'The mailbox is empty.');
  for (const m of rows) {
    const flags = `${m.read_at ? ' ' : '•'}${m.forward_error ? '!' : ' '}`;
    const when = m.received_at.slice(0, 16).replace('T', ' ');
    console.log(`${flags} ${m.id}  ${line(when)}  ${pad(line(sender(m)), 34)}  ${line(m.subject ?? '(no subject)')}`);
  }
  if (rows.some((m) => m.forward_error)) console.log('\n! = forwarding to Gmail failed for that message (it is still stored here).');
} else if (command === 'read') {
  const [m] = query(`SELECT * FROM messages WHERE id = '${requireId()}'`);
  if (!m) throw new Error(`No message ${id}`);
  const attachments = JSON.parse(m.attachments || '[]');
  console.log(
    [
      `From:     ${line(sender(m))}`,
      `To:       ${line(m.to_header ?? m.envelope_to)}`,
      m.cc_header && `Cc:       ${line(m.cc_header)}`,
      m.reply_to && `Reply-To: ${line(m.reply_to)}`,
      `Date:     ${line(m.received_at)}`,
      `Subject:  ${line(m.subject ?? '(no subject)')}`,
      line(`Checks:   spf=${m.spf ?? '?'} dkim=${m.dkim ?? '?'} dmarc=${m.dmarc ?? '?'}`),
      line(`Gmail:    ${m.forwarded_to ? `forwarded to ${m.forwarded_to}` : `not forwarded${m.forward_error ? ` (${m.forward_error})` : ''}`}`),
      attachments.length && line(`Files:    ${attachments.map((a) => `${a.filename ?? 'unnamed'} (${a.mimeType}, ${a.size} B)`).join(', ')}`),
      '',
      // Mail ends its lines with CR LF; left in, every line would end in a "?".
      clean((m.text_body?.trim() || (m.html_body ? stripHtml(m.html_body) : '(empty body)')).replace(/\r\n?/g, '\n')),
    ]
      .filter((line) => line !== null && line !== undefined && line !== false && line !== 0)
      .join('\n'),
  );
  if (!m.read_at) query(`UPDATE messages SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = '${id}'`);
} else if (command === 'raw') {
  const [m] = query(`SELECT hex(raw) AS raw, raw_size FROM messages WHERE id = '${requireId()}'`);
  if (!m?.raw) throw new Error(m ? `Message ${id} was ${m.raw_size} bytes; only messages under 1 MB keep their raw MIME.` : `No message ${id}`);
  mkdirSync('.cache/mail', { recursive: true });
  writeFileSync(`.cache/mail/${id}.eml`, Buffer.from(m.raw, 'hex'));
  console.log(`saved .cache/mail/${id}.eml`);
} else {
  console.error('Usage: npm run mail [-- unread | read <id> | raw <id>]');
  process.exit(1);
}
