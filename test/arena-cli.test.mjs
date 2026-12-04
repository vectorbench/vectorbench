// What `npm run arena` prints about pending drawings and the partners: the
// commands it suggests have to run on the database the first one did. Wrangler is replaced by a stand-in that answers every query with
// the rows the test hands it.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ARENA = fileURLToPath(new URL('../scripts/arena.mjs', import.meta.url));

const bin = mkdtempSync(join(tmpdir(), 'vb-arena-'));
writeFileSync(join(bin, 'wrangler'), `#!/bin/sh\nprintf '[{"results":%s}]' "\${FAKE_ROWS:-[]}"\n`);
chmodSync(join(bin, 'wrangler'), 0o755);

function arena(args, rows = []) {
  return execFileSync(process.execPath, [ARENA, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_ROWS: JSON.stringify(rows) },
  });
}

const STAGING = ['--remote', '--env', 'staging'];

test('the invite codes, applications, DM asks and Launch pad commands are gone', () => {
  for (const command of ['invite', 'applications', 'asks', 'held', 'submitters']) {
    assert.throws(() => arena([command]), /Unknown command/, command);
  }
});

test('a pending drawing is tagged when it came with an X post or from a partner, credited or not', () => {
  const row = { id: 'mh0abcde-0123abcd', created_at: '2026-11-18T10:00:00.000Z', prompt_id: 'fox', model_id: 'alpha', model_claim: null, credit_platform: 'x', credit_handle: 'ada_draws', post_url: null, partner: 1, size: 2048 };
  assert.match(arena(['pending'], [row]), /x:ada_draws \+partner/);
  assert.match(arena(['pending'], [{ ...row, credit_platform: null, credit_handle: null }]), /no credit \+partner/);
  assert.match(arena(['pending'], [{ ...row, partner: 0, post_url: 'https://x.com/ada_draws/status/1' }]), /x:ada_draws \+post /);
  assert.doesNotMatch(arena(['pending'], [{ ...row, partner: 0 }]), /\+pad|\+partner/);
});

test('a waiting partner application says what they run and suggests the decision on the same database', () => {
  const partner = {
    id: 'mh0abcde-0123abcd', created_at: '2026-11-16T10:00:00.000Z', provider: 'discord', email: 'p@example.com', email_verified: 1, name: 'P',
    discord_handle: 'p#1', credit_platform: 'x', credit_handle: 'someone', setup: 'Pro plan, latest CLI', links: null, drawings: 27,
    status: 'pending', note: null, decided_at: null, has_key: 0, key_issued_at: null, last_used_at: null,
  };
  const out = arena(['partners', ...STAGING], [partner]);
  assert.match(out, /Runs\s+Pro plan, latest CLI/);
  assert.doesNotMatch(out, /harness/i);
  assert.match(out, /p@example.com \(verified\)/);
  assert.match(out, /partners approve mh0abcde-0123abcd --remote --env staging {3}\(or decline\)/);
  const approved = arena(['partners', '--all'], [{ ...partner, status: 'approved', decided_at: '2026-11-17T09:00:00.000Z', has_key: 1, key_issued_at: '2026-11-17T09:30:00.000Z', last_used_at: null }]);
  assert.match(approved, /issued 2026-11-17 09:30, never used/);
  assert.doesNotMatch(approved, /then:/);
});

test('deciding on a partner reports the database, and a decline says the key is off', () => {
  const found = { id: 'mh0abcde-0123abcd', status: 'pending', email: 'p@example.com', email_verified: 1, credit_platform: 'x', credit_handle: 'someone' };
  assert.match(arena(['partners', 'approve', found.id, '--remote'], [found]), /Approved x:someone \(live database\)/);
  assert.match(arena(['partners', 'decline', found.id], [found]), /Declined x:someone \(local database\)[\s\S]*key issued for it is switched off/);
  assert.match(arena(['partners', 'off', found.id], [{ ...found, status: 'approved' }]), /Suspended x:someone/);
  assert.match(arena(['partners', 'on', found.id], [{ ...found, status: 'suspended' }]), /approved again/);
});

test('partners’ pending drawings are grouped by setup, with the commands for that setup', () => {
  const rows = [
    { id: 'mh0aaaaa-0123abcd', prompt_id: 'pelican-bicycle', model_id: 'gpt-6-astra', setup_id: 'mh0setup-0123abcd', partner_id: 'p', created_at: '2026-11-17T10:00:00.000Z', credit_platform: 'x', credit_handle: 'someone', params: '{"madeWith":"Codex 0.98.0"}', effort: 'max' },
    { id: 'mh0bbbbb-0123abcd', prompt_id: 'owl', model_id: 'gpt-6-astra', setup_id: 'mh0setup-0123abcd', partner_id: 'p', created_at: '2026-11-17T10:01:00.000Z', credit_platform: 'x', credit_handle: 'someone', params: '{}', effort: 'max' },
  ];
  const out = arena(['partners', 'pending', '--remote'], rows);
  assert.match(out, /setup mh0setup-0123abcd {2}2 waiting {2}x:someone {2}Codex 0\.98\.0, gpt-6-astra, effort max/);
  assert.match(out, /mh0aaaaa-0123abcd {2}pelican-bicycle/);
  assert.match(out, /`show <id>` saves/);
  assert.match(out, /partners live mh0setup-0123abcd --remote\n/);
  assert.match(out, /partners reject mh0setup-0123abcd --note "<why>" --remote\n/);
});

test('setups print their parameters pretty with --full, and live and reject need what they need', () => {
  const setup = { id: 'mh0setup-0123abcd', partner_id: 'p', model_id: 'gpt-6-astra', effort: 'max', params: '{"os":"Linux"}', created_at: '2026-11-17T10:00:00.000Z', credit_platform: 'x', credit_handle: 'someone', pending: 3, live: 1, rejected: 0, retired: 0 };
  assert.match(arena(['partners', 'setups', '--full'], [setup]), /drawings: 3 pending, 1 live, 0 rejected, 0 retired[\s\S]*"os": "Linux"/);
  assert.doesNotMatch(arena(['partners', 'setups'], [setup]), /"os"/);
  assert.match(arena(['partners', 'live', setup.id], [{ ...setup, n: 3 }]), /3 drawings of setup mh0setup-0123abcd are live\./);
  assert.match(arena(['partners', 'reject', setup.id, '--note', 'edited'], [{ ...setup, n: 3 }]), /Rejected 3 drawings/);
  assert.throws(() => arena(['partners', 'reject', setup.id], [setup]), /Command failed/);
});

test('status counts one pool: every drawing and every vote, with no split by track', () => {
  const row = { models: 5, prompts: 10, live: 30, pending: 4, votes: 100, voters: 9, fitted: null };
  const out = arena(['status'], [row]);
  assert.match(out, /5 models, 10 prompts, 30 drawings in the arena/);
  assert.match(out, /100 votes from 9 voters/);
  assert.doesNotMatch(out, /track|preferred|harness/i);
});
