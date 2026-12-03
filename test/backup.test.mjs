import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect, restorable, splitSql } from '../scripts/backup.mjs';

test('statements end at a semicolon, but not one inside a string, a name or a comment', () => {
  const sql = [
    `PRAGMA defer_foreign_keys=TRUE;`,
    `CREATE TABLE t (`,
    `  a TEXT, -- the submitter's own words; kept as typed`,
    `  "odd;name" TEXT /* a block; with 'quotes' */`,
    `);`,
    `INSERT INTO "t" ("a","odd;name") VALUES('<svg><!-- a; b --><text>it''s; fine</text></svg>','x');`,
    `INSERT INTO "t" ("a","odd;name") VALUES('line one`,
    `line two -- not a comment; still the string','y')`,
  ].join('\n');
  const statements = splitSql(sql);
  assert.equal(statements.length, 4);
  assert.match(statements[1], /^CREATE TABLE t \([\s\S]*\)$/);
  assert.match(statements[2], /it''s; fine/);
  assert.match(statements[3], /still the string','y'\)$/);
  // And the pieces are a real database when put back together.
  assert.deepEqual(inspect(restorable(sql)), { t: 2 });
});

// What D1's export looks like: rows follow their table, so a child's rows
// can come before the parent table exists.
const D1_EXPORT = `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE entries (id TEXT PRIMARY KEY, svg TEXT NOT NULL, invite_id TEXT REFERENCES invites (id));
INSERT INTO "entries" ("id","svg","invite_id") VALUES('e1','<svg>a; b</svg>','i1');
INSERT INTO "entries" ("id","svg","invite_id") VALUES('e2','<svg/>',NULL);
CREATE TABLE invites (id TEXT PRIMARY KEY);
INSERT INTO "invites" ("id") VALUES('i1');
CREATE INDEX entries_invite ON entries (invite_id);
`;

test('a D1 export doesn’t load as it comes; reordered, it does, with every row', () => {
  assert.throws(() => inspect(D1_EXPORT), /no such table: main\.invites/);
  const fixed = restorable(D1_EXPORT);
  assert.deepEqual(inspect(fixed), { entries: 2, invites: 1 });
  assert.ok(fixed.indexOf('CREATE TABLE invites') < fixed.indexOf('INSERT INTO "entries"'));
  assert.ok(fixed.indexOf('CREATE INDEX') > fixed.indexOf('INSERT INTO "invites"'));
  // Doing it twice changes nothing.
  assert.equal(restorable(fixed), fixed);
});

test('a backup whose rows point at missing rows is refused', () => {
  const orphan = D1_EXPORT.replace(`INSERT INTO "invites" ("id") VALUES('i1');\n`, '');
  assert.throws(() => inspect(restorable(orphan)), /FOREIGN KEY|missing/i);
});
