// The to-do command sessions use to say where they are on a row of /dash
// (scripts/todo.mjs). Its writes go through Wrangler, so this checks the SQL
// it would send and what it refuses; test/dash.test.mjs runs that SQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, importRows, insert, matchMail, parse, replies, touch, update } from '../scripts/todo.mjs';

const AT = Date.parse('2026-12-01T10:00:00Z');
const sql = (argv) => update(parse(argv), AT);

test('a session says it is working, waiting for approval, asking, or done', () => {
  assert.equal(sql(['moonshot', 'working', '--session', 'kimi-credits']),
    "UPDATE outreach SET agent = 'working', agent_ask = NULL, agent_session = 'kimi-credits', agent_at = '2026-12-01T10:00:00.000Z', updated_at = '2026-12-01T10:00:00.000Z' WHERE id = 'moonshot'");
  assert.match(sql(['moonshot', 'approval', 'Email', 'the', 'draft', 'to', 'devrel']), /agent = 'approval', agent_ask = 'Email the draft to devrel'/);
  assert.match(sql(['moonshot', 'question', 'Which account?']), /agent = 'question', agent_ask = 'Which account\?'/);
  assert.match(sql(['moonshot', 'done']), /agent = NULL, agent_ask = NULL, agent_at = /);
});

test('quotes in what it says are escaped, not run', () => {
  assert.match(sql(['alibaba', 'question', "Ada's", "call'); DROP TABLE outreach; --"]), /agent_ask = 'Ada''s call''\); DROP TABLE outreach; --', agent_at = .* WHERE id = 'alibaba'$/);
});

test('marking it sent stamps it once and puts a follow-up a week on', () => {
  const sent = sql(['sponsor-rive', 'status', 'sent', '--note', 'through rive.app/contact']);
  assert.match(sent, /sent_at = CASE WHEN status = 'sent' THEN sent_at ELSE '2026-12-01T10:00:00.000Z' END/);
  assert.match(sent, /due = CASE WHEN status = 'sent' THEN due ELSE '2026-12-08' END/);
  assert.match(sent, /note = 'through rive.app\/contact'/);
  assert.doesNotMatch(sql(['sponsor-rive', 'status', 'sent', '--due', '2026-12-04']), /CASE WHEN status = 'sent' THEN due/);
  assert.match(sql(['sponsor-rive', 'status', 'granted']), /due = NULL/);
});

test('what it refuses', () => {
  assert.ok(sql(['Moonshot!', 'working']) instanceof Error);
  assert.ok(sql(['moonshot', 'approval']) instanceof Error);
  assert.ok(sql(['moonshot', 'status', 'won']) instanceof Error);
  assert.ok(sql(['moonshot', 'sleeping']) instanceof Error);
  assert.ok(sql(['moonshot', 'next']) instanceof Error);
  assert.ok(sql(['moonshot', 'working', '--due', 'soon']) instanceof Error);
  assert.equal(sql(['moonshot']), null); // just shows the row
});

test('the list says where each row stands and who is on it', () => {
  assert.equal(describe({ id: 'sponsor-fal', status: 'todo', agent: 'approval', agent_session: 'sponsor-fal', agent_ask: 'Send it' }),
    'sponsor-fal          to do                         ● Awaiting approval (sponsor-fal): Send it');
  assert.equal(describe({ id: 'openai-email', status: 'sent', due: '2026-12-08' }), 'openai-email         sent      follow up 2026-12-08');
});

test('a new row goes after the others, with what it needs', () => {
  const add = insert(parse(['add', 'cvp-terms', 'CVP', 'terms', '--lab', 'Yours', '--due', '2026-12-15', '--next', "Revoke the old key; it's unused"]), AT);
  assert.equal(add, "INSERT INTO outreach (id, lab, title, url, file, ask, next, sort, due, updated_at) VALUES ('cvp-terms', 'Yours', 'CVP terms', NULL, NULL, NULL, 'Revoke the old key; it''s unused', (SELECT COALESCE(MAX(sort), 0) + 1 FROM outreach), '2026-12-15', '2026-12-01T10:00:00.000Z')");
  assert.ok(insert(parse(['add', 'cvp-terms', 'CVP terms']), AT) instanceof Error); // no --lab
  assert.ok(insert(parse(['add', 'cvp-terms', '--lab', 'Yours']), AT) instanceof Error); // no title
  assert.ok(insert(parse(['add', 'CVP!', 'x', '--lab', 'Yours']), AT) instanceof Error);
  assert.ok(insert(parse(['add', 'cvp-terms', 'x', '--lab', 'Yours', '--due', 'soon']), AT) instanceof Error);
});

test('a row for a person carries who, how and which wave; a row without one is written as before', () => {
  const add = insert(parse(['add', 'deepmind-doe-email', 'Email to Jane Doe', '--lab', 'Google DeepMind', '--person', 'Jane Doe', '--role', 'Gemini API DevRel',
    '--channel', 'email', '--address', 'jane@deepmind.example', '--wave', '1']), AT);
  assert.match(add, /^INSERT INTO outreach \(id, lab, title, url, file, ask, next, sort, due, updated_at, person, role, channel, address, wave\) VALUES \('deepmind-doe-email', 'Google DeepMind', 'Email to Jane Doe', /);
  assert.match(add, /'Jane Doe', 'Gemini API DevRel', 'email', 'jane@deepmind\.example', 1\)$/);
  assert.ok(insert(parse(['add', 'x-row', 'x', '--lab', 'L', '--channel', 'fax']), AT) instanceof Error);
  assert.ok(insert(parse(['add', 'x-row', 'x', '--lab', 'L', '--wave', 'one']), AT) instanceof Error);
  assert.ok(insert(parse(['add', 'x-row', 'x', '--lab', 'L', '--channel', 'email', '--address', 'not an address']), AT) instanceof Error);
  assert.match(sql(['deepmind-doe-email', '--role', 'Evals lead', '--wave', '2']), /role = 'Evals lead', wave = 2, updated_at = /);
  assert.match(sql(['deepmind-doe-email', 'status', 'talking']), /status = 'talking'/);
});

test('the list shows the person, the channel and the wave when a row has them', () => {
  assert.equal(describe({ id: 'deepmind-doe-email', status: 'talking', due: '2026-12-27', wave: 1, channel: 'email', person: 'Jane Doe', address: 'jane@deepmind.example' }, 22),
    'deepmind-doe-email     talking   follow up 2026-12-27 w1 · email · Jane Doe · jane@deepmind.example');
  assert.equal(describe({ id: 'openai-rap', status: 'sent', due: '2026-12-08', channel: 'program' }), 'openai-rap           sent      follow up 2026-12-08 program');
});

test('a touch out marks a row still to do as sent; a touch in marks it replied and due today', () => {
  const [add, row] = touch(parse(['touch', 'deepmind-doe-email', 'out', 'Letter', 'on', 'launch-day', 'access', '--ref', '3f9a1c2b7d0e']), AT);
  assert.equal(add, "INSERT INTO outreach_touches (row_id, at, direction, channel, summary, ref) VALUES ('deepmind-doe-email', '2026-12-01T10:00:00.000Z', 'out', (SELECT channel FROM outreach WHERE id = 'deepmind-doe-email'), 'Letter on launch-day access', '3f9a1c2b7d0e')");
  assert.match(row, /status = CASE WHEN status = 'todo' THEN 'sent' ELSE status END/);
  assert.match(row, /due = CASE WHEN status IN \('todo', 'sent', 'replied', 'talking'\) THEN '2026-12-08' ELSE due END/);
  const [, back] = touch(parse(['touch', 'deepmind-doe-email', 'in', 'She', 'wants', 'a', 'call', '--channel', 'x']), AT);
  assert.match(back, /status = CASE WHEN status IN \('replied', 'talking', 'granted'\) THEN status ELSE 'replied' END/);
  assert.match(back, /THEN due ELSE '2026-12-01' END/);
  const [dated, set] = touch(parse(['touch', 'deepmind-doe-email', 'out', 'Note', '--at', '2026-11-28', '--due', '2026-12-20', '--channel', 'linkedin']), AT);
  assert.match(dated, /'2026-11-28T00:00:00\.000Z', 'out', 'linkedin', 'Note', NULL\)$/);
  assert.match(set, /due = '2026-12-20'/);
  assert.doesNotMatch(set, /CASE WHEN status IN/);
  for (const argv of [['touch', 'deepmind-doe-email', 'sideways', 'x'], ['touch', 'deepmind-doe-email', 'out'], ['touch', 'Bad!', 'out', 'x'],
    ['touch', 'deepmind-doe-email', 'out', 'x', '--channel', 'fax'], ['touch', 'deepmind-doe-email', 'out', 'x', '--at', 'yesterday']]) {
    assert.ok(touch(parse(argv), AT) instanceof Error, argv.join(' '));
  }
});

test('sync matches a reply to the row written to that address, once; a shared domain is only "possibly"', () => {
  const rows = [{ id: 'deepmind-doe-email', address: 'Jane@DeepMind.example' }, { id: 'deepmind-roe-email', address: 'rich@deepmind.example' }, { id: 'openai-form', address: null }];
  const messages = [
    { id: 'mabc-0000000a', received_at: '2026-12-02T09:00:00.000Z', from_address: 'jane@deepmind.example', subject: "Re: launch-day access\x1b[2J" },
    { id: 'mabc-0000000b', received_at: '2026-12-02T10:00:00.000Z', from_address: 'press@deepmind.example', subject: 'Hello' },
    { id: 'mabc-0000000c', received_at: '2026-12-02T11:00:00.000Z', from_address: 'someone@elsewhere.example', subject: 'Hi' },
  ];
  const { matches, possibly } = matchMail(messages, rows);
  assert.deepEqual(matches.map((m) => [m.row.id, m.message.id]), [['deepmind-doe-email', 'mabc-0000000a']]);
  assert.deepEqual(possibly.map((m) => [m.row.id, m.message.id]), [['deepmind-doe-email', 'mabc-0000000b'], ['deepmind-roe-email', 'mabc-0000000b']]);
  const [first] = replies(matches, new Set(), AT);
  assert.match(first.sql[0], /VALUES \('deepmind-doe-email', '2026-12-02T09:00:00\.000Z', 'in', 'email', 'Email: Re: launch-day access\?\[2J', 'mabc-0000000a'\)$/);
  assert.equal(replies(matches, new Set(['deepmind-doe-email mabc-0000000a']), AT).length, 0);
});

test('import adds a row per person and usable channel, never over one that exists', () => {
  const labs = [{
    name: 'Google DeepMind', slug: 'deepmind', wave: 1,
    people: [
      { name: 'Jane Doe', role: 'DevRel', channels: { email: 'jane@deepmind.example', x: 'https://x.com/janedoe', linkedin: { url: 'https://www.linkedin.com/in/janedoe', file: 'notes/jane.md' } } },
      { name: 'Ada Doe', channels: [{ channel: 'email', address: 'ada@deepmind.example' }, { channel: 'fax', address: '123' }, { channel: 'x', handle: '' }] },
      { name: 'Rich Roe', channels: { email: { address: 'rich@deepmind.example', usable: false } } },
    ],
  }];
  const { add, skipped } = importRows(labs, new Map([['deepmind-doe-email', 'Jane Doe']]), AT, (path) => (path === 'notes/jane.md' ? 'Hi Jane, a short note.' : null));
  assert.deepEqual(add.map((a) => a.id), ['deepmind-doe-x', 'deepmind-doe-linkedin', 'deepmind-ada-doe-email']);
  assert.match(add[0].sql, /'X message to Jane Doe', 'https:\/\/x\.com\/janedoe'/);
  assert.match(add[0].sql, /'Jane Doe', 'DevRel', 'x', '@janedoe', 1\)$/);
  assert.match(add[1].sql, /'https:\/\/www\.linkedin\.com\/in\/janedoe', 'notes\/jane\.md', 'Hi Jane, a short note\.'/);
  assert.match(add[1].sql, /'linkedin', 'https:\/\/www\.linkedin\.com\/in\/janedoe', 1\)$/);
  assert.deepEqual(skipped.map((s) => s.id), ['deepmind-doe-email', 'deepmind-doe-fax', 'deepmind-doe-x', 'deepmind-roe-email']);
  assert.deepEqual(importRows(labs, new Set(['deepmind-doe-x']), AT).add.map((a) => a.id), ['deepmind-doe-email', 'deepmind-doe-linkedin', 'deepmind-ada-doe-email']);
  assert.throws(() => importRows({ labs: [] }, new Set()));
});
