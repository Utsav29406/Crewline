import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db, { end, ensureDefaultSettings, tx, DEFAULT_SETTINGS } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Any number, as long as nothing else uses it: the advisory lock that lets only one server apply the schema at a time.
const MIGRATE_LOCK = 724_310_519;

/** A fingerprint of schema.sql and the default settings: when it changes, the schema is applied again. */
const fingerprint = (schema) => crypto.createHash('sha256').update(schema).update(JSON.stringify(DEFAULT_SETTINGS)).digest('hex');

// Checks the table exists first rather than catching the error, since a failed query would abort the transaction.
const appliedVersion = async (runner) => {
  if (!(await runner.get(`SELECT to_regclass('schema_version') AS t`))?.t) return null; // a brand-new database
  return (await runner.get('SELECT version FROM schema_version WHERE id = 1'))?.version;
};

/**
 * Applies schema.sql, retrying while the database is still starting up.
 *
 * Every serverless cold start calls this. Running the schema takes table locks (ALTER TABLE takes an exclusive lock
 * even when the column already exists), and many servers starting at once under load deadlocked with live requests.
 * So a server first compares the stored fingerprint, a plain read that takes no table locks, and skips the schema
 * when it's already applied. When it does need applying, one server does it inside a transaction under an advisory
 * lock while the others wait, then find it applied.
 */
export async function migrate(retries = 20) {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const version = fingerprint(schema);
  for (let attempt = 1; ; attempt++) {
    try {
      if ((await appliedVersion(db)) === version) return;
      return await tx(async (t) => {
        await t.query(`SELECT pg_advisory_xact_lock(${MIGRATE_LOCK})`);
        if ((await appliedVersion(t)) === version) return; // another server applied it while this one waited
        await t.query(`CREATE TABLE IF NOT EXISTS schema_version (id INT PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL,
                         applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
        await t.query(schema);
        await ensureDefaultSettings(t);
        await t.run(`INSERT INTO schema_version (id, version) VALUES (1, ?)
                     ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, applied_at = now()`, [version]);
      });
    } catch (err) {
      // 40P01 (deadlock) can still happen while the schema is applied right after a deploy: the transaction rolls
      // back, so it's safe to try again.
      if (attempt >= retries || !['ECONNREFUSED', '57P03', '40P01'].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate()
    .then(() => console.log('Schema is up to date.'))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(end);
}
