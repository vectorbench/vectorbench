import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RECOUNT, binomialTail, findings, unvoidStatements, voidStatements } from '../scripts/audit.mjs';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { mulberry32, winProbability } from '../worker/rating.js';

// Keys are 32 hex digits, like the real ones: a… voters, b… addresses, c… networks.
const key = (letter, n) => `${letter}${String(n).padStart(31, '0')}`;
const START = Date.parse('2026-11-10T12:00:00.000Z');
const SKILL = { astra: 1060, vela: 1030, orbit: 1000, comet: 970, lumen: 940 };
const MODELS = Object.keys(SKILL);
const BOT = key('a', 99);

let serial = 0;
/** One vote row, as `audit` reads them from the database. */
const vote = (v) => ({
  matchup_id: `m${serial++}`,
  left_model: 'astra',
  right_model: 'vela',
  outcome: 'left',
  net_hash: null,
  think_ms: 6000,
  counted: 1,
  ...v,
  created_at: new Date(v.at).toISOString(),
});

/** Fifteen people voting on what they see, each from their own address. */
function honestVotes(seed = 11) {
  const random = mulberry32(seed);
  const votes = [];
  for (let voter = 0; voter < 15; voter++) {
    for (let n = 0; n < 40; n++) {
      const left = MODELS[Math.floor(random() * MODELS.length)];
      const others = MODELS.filter((m) => m !== left);
      const right = others[Math.floor(random() * others.length)];
      const roll = random();
      const outcome = roll < 0.07 ? 'tie' : roll < 0.11 ? 'both_bad' : random() < winProbability(SKILL[left], SKILL[right]) ? 'left' : 'right';
      votes.push(
        vote({
          left_model: left,
          right_model: right,
          outcome,
          voter_id: key('a', voter),
          ip_hash: key('b', voter),
          net_hash: key('c', voter),
          think_ms: 4000 + Math.floor(random() * 11000),
          at: START + voter * 7000 + n * 180_000,
        }),
      );
    }
  }
  return votes;
}

/** A script that votes in under a second and always picks "lumen". */
function botVotes() {
  return Array.from({ length: 40 }, (_, n) => {
    const other = MODELS[n % 4];
    const lumenLeft = n % 2 === 0;
    return vote({
      left_model: lumenLeft ? 'lumen' : other,
      right_model: lumenLeft ? other : 'lumen',
      outcome: lumenLeft ? 'left' : 'right',
      voter_id: BOT,
      ip_hash: key('b', 99),
      net_hash: key('c', 99),
      think_ms: 700 + (n % 5) * 60,
      at: START + n * 60_000,
    });
  });
}

/** A database holding these votes, with the running totals built from them. */
function databaseWith(votes) {
  const { sqlite } = openLocalD1();
  const insert = sqlite.prepare(
    `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, net_hash, think_ms, counted, created_at)
     VALUES (?, 'lighthouse', 'e1', 'e2', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const v of votes) insert.run(v.matchup_id, v.left_model, v.right_model, v.outcome, v.voter_id, v.ip_hash, v.net_hash, v.think_ms, v.counted, v.created_at);
  sqlite.exec(RECOUNT.join('\n'));
  return sqlite;
}

const all = (sqlite, sql) => sqlite.prepare(sql).all().map((row) => ({ ...row }));
const totals = (sqlite) => ({
  pairs: all(sqlite, `SELECT * FROM pair_counts ORDER BY model_a, model_b`),
  votes: all(sqlite, `SELECT value FROM meta WHERE key = 'votes_total'`)[0].value,
});

test('the exact binomial tail', () => {
  assert.equal(binomialTail(0, 10, 0.5), 1);
  assert.ok(Math.abs(binomialTail(10, 10, 0.5) - 1 / 1024) < 1e-12);
  assert.ok(Math.abs(binomialTail(9, 10, 0.5) - 11 / 1024) < 1e-12);
  // Thousands of votes still give a number, not NaN or Infinity.
  assert.ok(Math.abs(binomialTail(2500, 5000, 0.5) - 0.5) < 0.01);
});

test('a bot that votes fast for one model is flagged both ways; honest voters are not', () => {
  const sqlite = databaseWith([...honestVotes(), ...botVotes()]);
  // Read back the way `audit` does, so the row shape is the database's.
  const rows = all(sqlite, `SELECT voter_id, ip_hash, net_hash, left_model, right_model, outcome, think_ms, counted, created_at FROM votes`);
  const found = findings(rows, { names: { lumen: 'Lumen 3' } });

  assert.deepEqual(found.map((f) => [f.kind, f.target, f.key, f.votes]), [
    ['one-sided', 'voter', BOT, 40],
    ['fast', 'voter', BOT, 40],
  ]);
  assert.match(found[0].detail, /^picked Lumen 3 in 40 of 40 matchups; other voters pick it \d+% of the time$/);
  assert.match(found[1].detail, /^took 0\.8 seconds on a typical vote, over 40 votes$/);
});

test('a voter who never picks a model is flagged as one-sided against it', () => {
  const against = Array.from({ length: 30 }, (_, n) =>
    vote({ left_model: 'astra', right_model: 'comet', outcome: 'right', voter_id: BOT, ip_hash: key('b', 99), at: START + n * 240_000 }),
  );
  const found = findings([...honestVotes(), ...against]);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'one-sided');
  assert.equal(found[0].key, BOT);
  // One finding per voter for this signal, about the model it is most lopsided on.
  assert.match(found[0].detail, /^picked (astra in 0|comet in 30) of 30 matchups; /);
});

test('votes that are already left out are not judged for pace or sides', () => {
  const found = findings([...honestVotes(), ...botVotes().map((v) => ({ ...v, counted: 0 }))]);
  assert.deepEqual(found, []);
});

test('an address with many voter IDs is flagged', () => {
  const crowd = (voters) =>
    Array.from({ length: voters * 3 }, (_, n) => vote({ voter_id: key('a', 200 + (n % voters)), ip_hash: key('b', 200), outcome: n % 2 ? 'left' : 'right', at: START + n * 600_000 }));

  assert.deepEqual(findings(crowd(5)), []);
  const found = findings(crowd(6));
  assert.deepEqual(found.map((f) => [f.kind, f.target, f.key, f.votes]), [['crowded', 'address', key('b', 200), 18]]);
  assert.match(found[0].detail, /^6 voter IDs voted from this address, 18 votes in all$/);
});

test('a burst from one address is flagged', () => {
  const stream = (gapMs) =>
    Array.from({ length: 120 }, (_, n) => vote({ voter_id: key('a', 300), ip_hash: key('b', 300), outcome: n % 2 ? 'left' : 'right', at: START + n * gapMs }));

  // 120 votes a minute apart: 60 in any one hour.
  assert.deepEqual(findings(stream(60_000)), []);
  const found = findings(stream(30_000));
  assert.deepEqual(found.map((f) => [f.kind, f.target, f.key]), [['burst', 'address', key('b', 300)]]);
  assert.match(found[0].detail, /^120 votes from this address in the hour from 2026-11-10 12:00 UTC$/);
});

test('a burst spread over one network is flagged; votes with no network are not grouped', () => {
  // Eight addresses, 20 votes each inside 40 minutes: no address stands out.
  const spread = (net) =>
    Array.from({ length: 160 }, (_, n) =>
      vote({ voter_id: key('a', 400 + (n % 8)), ip_hash: key('b', 400 + (n % 8)), net_hash: net, outcome: (n >> 3) % 2 ? 'left' : 'right', at: START + n * 15_000 }),
    );

  const found = findings(spread(key('c', 400)));
  assert.deepEqual(found.map((f) => [f.kind, f.target, f.key, f.votes]), [['burst', 'network', key('c', 400), 160]]);
  assert.match(found[0].detail, /^160 votes from this network in the hour from /);
  assert.deepEqual(findings(spread(null)), []);
});

test('a network with many voter IDs is flagged, until its votes are all left out', () => {
  const many = Array.from({ length: 30 }, (_, n) =>
    vote({ voter_id: key('a', 500 + (n % 10)), ip_hash: key('b', 500 + (n % 10)), net_hash: key('c', 500), outcome: n % 2 ? 'left' : 'right', at: START + n * 3_600_000 }),
  );
  const found = findings(many);
  assert.deepEqual(found.map((f) => [f.kind, f.target, f.key]), [['burst', 'network', key('c', 500)]]);
  assert.match(found[0].detail, /^10 voter IDs voted from this network, 30 votes in all$/);
  assert.deepEqual(findings(many.map((v) => ({ ...v, counted: 0 }))), []);
});

test('voiding a voter takes exactly their votes out of the totals, and unvoiding puts them back', () => {
  const honest = honestVotes();
  const sqlite = databaseWith([...honest, ...botVotes()]);
  sqlite.exec(`INSERT INTO meta (key, value) VALUES ('ratings_votes', '640'), ('ratings_at', '2026-11-10T12:00:00.000Z');`);
  const before = totals(sqlite);
  assert.equal(before.votes, '640');
  // What the totals are without the bot: the same votes, minus theirs.
  const expected = totals(databaseWith(honest));

  const at = '2026-11-16T09:30:00.000Z';
  sqlite.exec(voidStatements('voter', BOT, "it's a script; always picks lumen", at).join('\n'));

  assert.deepEqual(totals(sqlite), expected);
  assert.equal(expected.votes, '600');
  assert.deepEqual(all(sqlite, `SELECT * FROM blocks`), [{ key: BOT, kind: 'voter', note: "it's a script; always picks lumen", votes: 40, created_at: at }]);
  assert.deepEqual(all(sqlite, `SELECT counted, voided_at, void_note, COUNT(*) AS n FROM votes WHERE voter_id = '${BOT}' GROUP BY 1, 2, 3`), [
    { counted: 0, voided_at: at, void_note: "it's a script; always picks lumen", n: 40 },
  ]);
  assert.equal(all(sqlite, `SELECT COUNT(*) AS n FROM votes WHERE voided_at IS NOT NULL AND voter_id != '${BOT}'`)[0].n, 0);
  // The Worker refits the ratings when these are gone.
  assert.deepEqual(all(sqlite, `SELECT key FROM meta WHERE key IN ('ratings_votes', 'ratings_at')`), []);

  // A vote the Worker stores after the block, uncounted, as worker/index.js does.
  sqlite.exec(
    `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, counted, voided_at, void_note, created_at)
     VALUES ('late', 'lighthouse', 'e1', 'e2', 'lumen', 'astra', 'left', '${BOT}', '${key('b', 99)}', 700, 0, '2026-11-16T10:00:00.000Z', 'blocked', '2026-11-16T10:00:00.000Z');`,
  );
  // Voiding again finds nothing new to take out and keeps the count.
  sqlite.exec(voidStatements('voter', BOT, 'still a script', '2026-11-16T11:00:00.000Z').join('\n'));
  assert.deepEqual(all(sqlite, `SELECT votes, note, created_at FROM blocks`), [{ votes: 40, note: 'still a script', created_at: at }]);
  assert.deepEqual(totals(sqlite), expected);

  sqlite.exec(`DELETE FROM votes WHERE matchup_id = 'late';`);
  sqlite.exec(unvoidStatements('voter', BOT).join('\n'));
  assert.deepEqual(totals(sqlite), before);
  assert.deepEqual(all(sqlite, `SELECT * FROM blocks`), []);
  assert.equal(all(sqlite, `SELECT COUNT(*) AS n FROM votes WHERE counted = 0 OR voided_at IS NOT NULL OR void_note IS NOT NULL`)[0].n, 0);
});

test('voiding an address or a network matches on its own column', () => {
  const sqlite = databaseWith([...honestVotes(), ...botVotes()]);
  const before = totals(sqlite);
  const at = '2026-11-16T09:30:00.000Z';

  sqlite.exec(voidStatements('address', key('b', 99), 'bot address', at).join('\n'));
  sqlite.exec(voidStatements('network', key('c', 3), 'bot network', at).join('\n'));
  assert.equal(totals(sqlite).votes, '560');
  assert.deepEqual(all(sqlite, `SELECT kind, votes FROM blocks ORDER BY kind`), [
    { kind: 'address', votes: 40 },
    { kind: 'network', votes: 40 },
  ]);
  assert.equal(all(sqlite, `SELECT COUNT(DISTINCT voter_id) AS n FROM votes WHERE counted = 0`)[0].n, 2);

  sqlite.exec(unvoidStatements('network', key('c', 3)).join('\n'));
  assert.equal(totals(sqlite).votes, '600');
  sqlite.exec(unvoidStatements('address', key('b', 99)).join('\n'));
  assert.deepEqual(totals(sqlite), before);
});

test('unvoiding a voter leaves out the votes their address is still blocked for', () => {
  const sqlite = databaseWith([...honestVotes(), ...botVotes()]);
  const at = '2026-11-16T09:30:00.000Z';
  sqlite.exec(voidStatements('voter', BOT, 'script', at).join('\n'));
  sqlite.exec(voidStatements('address', key('b', 99), 'script address', '2026-11-16T09:31:00.000Z').join('\n'));

  sqlite.exec(unvoidStatements('voter', BOT).join('\n'));
  assert.equal(totals(sqlite).votes, '600');
  assert.deepEqual(all(sqlite, `SELECT kind FROM blocks`), [{ kind: 'address' }]);

  sqlite.exec(unvoidStatements('address', key('b', 99)).join('\n'));
  assert.equal(totals(sqlite).votes, '640');
});

test('a bad kind, key, note or time is refused before any SQL is written', () => {
  const at = '2026-11-16T09:30:00.000Z';
  assert.throws(() => voidStatements('model', BOT, 'why', at), /voter, address or network/);
  assert.throws(() => voidStatements('constructor', BOT, 'why', at), /voter, address or network/);
  assert.throws(() => voidStatements('voter', 'seed-voter-1', 'why', at), /32 hex digits/);
  assert.throws(() => voidStatements('voter', BOT.toUpperCase(), 'why', at), /32 hex digits/);
  assert.throws(() => voidStatements('voter', `${BOT}' OR 1=1 --`, 'why', at), /32 hex digits/);
  assert.throws(() => voidStatements('voter', undefined, 'why', at), /32 hex digits/);
  assert.throws(() => voidStatements('voter', BOT, '  ', at), /--note/);
  assert.throws(() => voidStatements('voter', BOT, 'why', 'yesterday'), /ISO 8601/);
  assert.throws(() => unvoidStatements('everyone', BOT), /voter, address or network/);
  assert.throws(() => unvoidStatements('address', 'abc'), /32 hex digits/);
});
