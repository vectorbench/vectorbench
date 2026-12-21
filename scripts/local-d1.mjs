// A stand-in for the Worker's D1 binding, backed by Node's built-in SQLite.
// The API tests (test/api.test.mjs) run worker/index.js against it, with the
// real migrations applied, so no Wrangler or network is needed.
//
// It covers the part of the D1 API the Worker uses: prepare().bind() with
// first(), all() and run(), and batch() as one transaction.

import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

const READS = /^\s*(?:SELECT|WITH|PRAGMA)\b|\bRETURNING\b/i;
// D1 runs a query with at most 100 bound parameters; SQLite here would take 32,766.
export const D1_MAX_PARAMS = 100;

class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    // D1 refuses undefined; so does this, loudly, rather than storing NULL.
    if (params.some((p) => p === undefined)) throw new TypeError(`D1 can't bind undefined: ${this.sql}`);
    return new Statement(this.db, this.sql, params);
  }

  execute() {
    if (this.params.length > D1_MAX_PARAMS) throw new Error('D1_ERROR: too many SQL variables: SQLITE_ERROR');
    const statement = this.db.prepare(this.sql);
    if (READS.test(this.sql)) {
      return { success: true, results: statement.all(...this.params).map((row) => ({ ...row })), meta: { changes: 0 } };
    }
    const { changes, lastInsertRowid } = statement.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } };
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }

  async first(column) {
    const row = this.execute().results[0] ?? null;
    return row && column ? row[column] : row;
  }
}

/** An empty database with every migration applied, in order. */
export function openLocalD1() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }
  return {
    /** The SQLite handle itself, for a test to arrange or inspect rows. */
    sqlite: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map((s) => s.execute());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
