// The to-do command sessions use to say where they are on a row of /dash
// (scripts/todo.mjs). Its writes go through Wrangler, so this checks the SQL
// it would send and what it refuses; test/dash.test.mjs runs that SQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, insert, parse, update } from '../scripts/todo.mjs';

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
