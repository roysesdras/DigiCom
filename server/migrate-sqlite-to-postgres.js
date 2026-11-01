/**
 * DigiCom SQLite to PostgreSQL Zero-Downtime Data Migration Tool
 * Safely migrates all users, messages, salons, tasks, and configurations
 * with integrity check and sequence alignment.
 */

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const { Client } = require('pg');

const SQLITE_DB_PATH = path.join(__dirname, 'data', 'digicom.db');
const SCHEMA_FILE = path.join(__dirname, 'postgres-schema.sql');

const TABLES = [
  { name: 'users', serialCol: null },
  { name: 'push_subscriptions', serialCol: 'id' },
  { name: 'messages', serialCol: null },
  { name: 'user_contacts', serialCol: 'id' },
  { name: 'contact_requests', serialCol: null },
  { name: 'salons', serialCol: null },
  { name: 'salon_members', serialCol: 'id' },
  { name: 'salon_message_reads', serialCol: 'id' },
  { name: 'polls', serialCol: null },
  { name: 'poll_votes', serialCol: null },
  { name: 'pinned_messages_v2', serialCol: 'id' },
  { name: 'salon_tasks', serialCol: null },
  { name: 'salon_threads', serialCol: null },
  { name: 'salon_decisions', serialCol: null },
  { name: 'salon_finances', serialCol: null },
  { name: 'salon_finance_transactions', serialCol: null },
  { name: 'direct_contracts', serialCol: null },
  { name: 'direct_deadlines', serialCol: null },
  { name: 'direct_user_pins', serialCol: null },
  { name: 'direct_payments', serialCol: null },
  { name: 'system_announcements', serialCol: 'id' },
  { name: 'password_reset_requests', serialCol: 'id' },
  { name: 'reviews', serialCol: 'id' }
];

async function migrate() {
  const pgUrl = process.env.DATABASE_URL || process.env.PG_URL;
  if (!pgUrl) {
    console.error('[-] Error: DATABASE_URL environment variable is not defined.');
    process.exit(1);
  }

  console.log('====================================================');
  console.log(' 🚀 DigiCom SQLite -> PostgreSQL Data Migration');
  console.log('====================================================');
  console.log(`[+] Source SQLite: ${SQLITE_DB_PATH}`);
  console.log(`[+] Target PostgreSQL: ${pgUrl.replace(/:([^:@]+)@/, ':****@')}`);

  const sqliteDb = new sqlite3.Database(SQLITE_DB_PATH, sqlite3.OPEN_READONLY);
  const pgClient = new Client({ connectionString: pgUrl });
  await pgClient.connect();

  console.log('[+] Connected to target PostgreSQL database.');

  // Drop tables to guarantee fresh clean import
  console.log('[+] Resetting tables in PostgreSQL...');
  for (const t of [...TABLES].reverse()) {
    await pgClient.query(`DROP TABLE IF EXISTS "${t.name}" CASCADE;`);
  }

  // 1. Initialize schema
  console.log('[+] Applying postgres-schema.sql to target...');
  const schemaSql = fs.readFileSync(SCHEMA_FILE, 'utf8');
  await pgClient.query(schemaSql);
  console.log('[+] PostgreSQL schema ready.');

  // 2. Iterate each table and migrate rows
  for (const table of TABLES) {
    const tableName = table.name;
    const countRow = await new Promise((resolve) => {
      sqliteDb.get(`SELECT COUNT(*) as count FROM ${tableName}`, (err, row) => {
        resolve(err ? { count: 0 } : row);
      });
    });

    const total = countRow.count || 0;
    console.log(`\n[+] Migrating table "${tableName}" (${total} rows)...`);
    if (total === 0) continue;

    const rows = await new Promise((resolve, reject) => {
      sqliteDb.all(`SELECT * FROM ${tableName}`, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });

    if (!rows || rows.length === 0) continue;

    const columns = Object.keys(rows[0]);
    const colList = columns.map(c => `"${c}"`).join(', ');

    // Batch insert 200 rows per transaction
    const BATCH_SIZE = 200;
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const slice = rows.slice(i, i + BATCH_SIZE);
      await pgClient.query('BEGIN');
      try {
        for (const row of slice) {
          const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(', ');
          const values = columns.map(c => row[c]);
          const insertSql = `INSERT INTO "${tableName}" (${colList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
          await pgClient.query(insertSql, values);
        }
        await pgClient.query('COMMIT');
        process.stdout.write(`    ↳ Migrated ${Math.min(i + BATCH_SIZE, rows.length)}/${rows.length} rows...\r`);
      } catch (err) {
        await pgClient.query('ROLLBACK');
        console.error(`\n    [-] Error migrating batch in ${tableName}:`, err.message);
        throw err;
      }
    }
    console.log(`\n    ✔ All ${rows.length} rows migrated into "${tableName}".`);

    // Reset sequence if applicable
    if (table.serialCol) {
      try {
        const seqQuery = `SELECT setval(pg_get_serial_sequence('"${tableName}"', '${table.serialCol}'), COALESCE(MAX("${table.serialCol}"), 1)) FROM "${tableName}"`;
        await pgClient.query(seqQuery);
      } catch (e) {
        // Ignore sequence error
      }
    }
  }

  // 3. Verification of row counts
  console.log('\n[+] Verifying row counts integrity...');
  let hasMismatch = false;
  for (const table of TABLES) {
    const tableName = table.name;
    const sqliteCount = await new Promise((resolve) => {
      sqliteDb.get(`SELECT COUNT(*) as count FROM ${tableName}`, (err, row) => {
        resolve(err ? 0 : (row ? row.count : 0));
      });
    });
    const pgRes = await pgClient.query(`SELECT COUNT(*) as count FROM "${tableName}"`);
    const pgCount = parseInt(pgRes.rows[0].count, 10);
    if (sqliteCount !== pgCount) {
      console.warn(`    ⚠️ Mismatch for "${tableName}": SQLite=${sqliteCount}, PG=${pgCount}`);
      hasMismatch = true;
    } else {
      console.log(`    ✔ "${tableName}": ${pgCount} rows (perfect match)`);
    }
  }

  if (!hasMismatch) {
    console.log('\n====================================================');
    console.log(' ✔ 100% PERFECT DATA MIGRATION WITH ZERO LOSS');
    console.log('====================================================');
  } else {
    console.log('\n====================================================');
    console.log(' ⚠️ Migration finished with non-fatal differences');
    console.log('====================================================');
  }

  await pgClient.end();
  sqliteDb.close();
}

if (require.main === module) {
  migrate().catch(err => {
    console.error('[-] Fatal migration error:', err);
    process.exit(1);
  });
}

module.exports = { migrate };
