const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Load environment variables if needed
if (!process.env.MESSAGE_ENCRYPTION_KEY) {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split('\n').forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const key = trimmed.substring(0, idx).trim();
        const val = trimmed.substring(idx + 1).trim();
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    });
  }
}

// 256-bit AES encryption key derived from environment with resilient fallback list
const CANDIDATE_KEY_STRINGS = [
  process.env.MESSAGE_ENCRYPTION_KEY,
  process.env.JWT_SECRET,
  'a8c47454f8a9b15af5e9d756df8a33668eb22ea2cc9562e79da599807db22ba951083093c5a91c7f02949ef24fefb419',
  '49f5ec5d976bcf67d22c28efe04f709a16564d34dc670a3caf01458504037852',
  'digicom_fallback_message_secret_salt_2026'
].filter(Boolean);

const DECRYPTION_KEYS = [];
const seenKeyHex = new Set();
for (const raw of CANDIDATE_KEY_STRINGS) {
  const k = crypto.createHash('sha256').update(String(raw)).digest();
  const hex = k.toString('hex');
  if (!seenKeyHex.has(hex)) {
    seenKeyHex.add(hex);
    DECRYPTION_KEYS.push(k);
  }
}
const MESSAGE_ENCRYPTION_KEY = DECRYPTION_KEYS[0];

/**
 * Encrypt message content with AES-256-GCM
 * Output format: enc:v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>
 */
function encryptMessageContent(plainText) {
  if (plainText === null || plainText === undefined) return plainText;
  const textStr = typeof plainText === 'string' ? plainText : JSON.stringify(plainText);
  if (textStr.startsWith('enc:v1:')) return textStr; // Already encrypted

  try {
    const iv = crypto.randomBytes(12); // Standard 96-bit IV for AES-GCM
    const cipher = crypto.createCipheriv('aes-256-gcm', MESSAGE_ENCRYPTION_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(textStr, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `enc:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  } catch (err) {
    console.error('[-] Encryption error:', err.message);
    return textStr;
  }
}

/**
 * Decrypt message content with AES-256-GCM
 * Returns plaintext or falls back gracefully
 */
function decryptMessageContent(cipherText) {
  if (!cipherText || typeof cipherText !== 'string' || !cipherText.startsWith('enc:v1:')) {
    return cipherText; // Plaintext (legacy or unencrypted)
  }

  try {
    const parts = cipherText.split(':');
    if (parts.length !== 5) return cipherText;
    const iv = Buffer.from(parts[2], 'hex');
    const authTag = Buffer.from(parts[3], 'hex');
    const encrypted = Buffer.from(parts[4], 'hex');

    for (const key of DECRYPTION_KEYS) {
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        return decrypted.toString('utf8');
      } catch (err) {
        // Try next candidate key
      }
    }
    console.error('[-] Failed to decrypt message content with any candidate key');
    return cipherText;
  } catch (err) {
    console.error('[-] Failed to decrypt message content:', err.message);
    return cipherText;
  }
}

function decryptRowContent(row) {
  if (!row) return row;
  if (typeof row.content === 'string' && row.content.startsWith('enc:v1:')) {
    row.content = decryptMessageContent(row.content);
  }
  if (typeof row.last_message === 'string' && row.last_message.startsWith('enc:v1:')) {
    row.last_message = decryptMessageContent(row.last_message);
  }
  return row;
}

function decryptRowsContent(rows) {
  if (!Array.isArray(rows)) return rows;
  for (let i = 0; i < rows.length; i++) {
    decryptRowContent(rows[i]);
  }
  return rows;
}

const pgUrl = process.env.DATABASE_URL;
let pgPool = null;

function preparePgQuery(sql, params = []) {
  let query = sql;
  if (/INSERT\s+OR\s+IGNORE\s+INTO/i.test(query)) {
    query = query.replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO');
    if (!/ON\s+CONFLICT/i.test(query)) {
      query += ' ON CONFLICT DO NOTHING';
    }
  }
  let paramIdx = 1;
  let inString = false;
  let quoteChar = '';
  let finalSql = '';
  for (let i = 0; i < query.length; i++) {
    const c = query[i];
    if (inString) {
      finalSql += c;
      if (c === quoteChar) {
        if (query[i + 1] === quoteChar) {
          finalSql += query[++i];
        } else {
          inString = false;
        }
      }
    } else {
      if (c === "'" || c === '"') {
        inString = true;
        quoteChar = c;
        finalSql += c;
      } else if (c === '?') {
        finalSql += '$' + (paramIdx++);
      } else {
        finalSql += c;
      }
    }
  }
  if (/^\s*INSERT\s+INTO\s+(system_announcements|push_subscriptions|reviews|password_reset_requests|user_contacts|salon_members|salon_message_reads|pinned_messages_v2)\b/i.test(finalSql)) {
    if (!/RETURNING/i.test(finalSql)) {
      finalSql += ' RETURNING id';
    }
  }
  return { text: finalSql, values: params };
}

if (pgUrl) {
  try {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: pgUrl,
      max: 25,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    });
    pgPool.on('error', (err) => {
      console.error('[-] Unexpected error on idle PostgreSQL client:', err.message);
    });
    console.log('[+] Connected to Enterprise PostgreSQL Database Pool.');
    pgPool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS backup_key_hash TEXT DEFAULT NULL`).catch((e) => {
      console.warn('[-] Could not ensure backup_key_hash column on PostgreSQL:', e.message);
    });
    pgPool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_lock_pin_hash TEXT DEFAULT NULL`).catch((e) => {
      console.warn('[-] Could not ensure chat_lock_pin_hash column on PostgreSQL:', e.message);
    });
    pgPool.query(`
      CREATE TABLE IF NOT EXISTS user_locked_chats (
        user_id TEXT NOT NULL,
        channel_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, channel_type, target_id)
      )
    `).catch((e) => {
      console.warn('[-] Could not ensure user_locked_chats table on PostgreSQL:', e.message);
    });
    pgPool.query(`ALTER TABLE system_announcements ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT NULL`).catch((e) => {
      console.warn('[-] Could not ensure image_url column on system_announcements:', e.message);
    });
    pgPool.query(`ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS platform TEXT DEFAULT NULL`)
      .then(async () => {
        await pgPool.query(`UPDATE push_subscriptions SET platform = 'android-fcm' WHERE endpoint LIKE 'fcm:%' AND platform IS NULL`);
        await pgPool.query(`
          DELETE FROM push_subscriptions ps
          WHERE ps.endpoint NOT LIKE 'fcm:%'
            AND (ps.platform IS NULL OR ps.platform = 'android-web')
            AND EXISTS (
              SELECT 1 FROM push_subscriptions f
              WHERE f.user_id = ps.user_id AND f.endpoint LIKE 'fcm:%'
            )
        `);
        await pgPool.query(`
          DELETE FROM push_subscriptions
          WHERE id IN (
            SELECT id FROM (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
              FROM push_subscriptions
              WHERE endpoint LIKE 'fcm:%'
            ) ranked
            WHERE ranked.rn > 2
          )
        `);
      })
      .catch((e) => {
        console.warn('[-] Could not ensure platform hygiene on push_subscriptions:', e.message);
      });
  } catch (err) {
    console.warn('[-] Could not initialize PostgreSQL pool, falling back to SQLite:', err.message);
    pgPool = null;
  }
}

const dbDir = path.join(__dirname, 'data');
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const dbPath = path.join(dbDir, 'digicom.db');
let db = null;

if (!pgPool) {
  db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('[-] Failed to connect to SQLite database:', err.message);
    } else {
      console.log('[+] Connected to SQLite database at:', dbPath);
      db.serialize(() => {
        db.run('PRAGMA journal_mode = WAL;');
        db.run('PRAGMA synchronous = NORMAL;');
        db.run('PRAGMA busy_timeout = 10000;');
        db.run('PRAGMA cache_size = -20000;');
        db.run('PRAGMA temp_store = MEMORY;');
      });
      setInterval(() => {
        db.run('PRAGMA wal_checkpoint(PASSIVE);', (err) => {
          if (err) console.warn('[-] WAL checkpoint warning:', err.message);
        });
      }, 60 * 60 * 1000);
      initTables();
    }
  });
}

// Helper for promisified queries with automatic decryption
async function run(sql, params = []) {
  if (pgPool) {
    const q = preparePgQuery(sql, params);
    const res = await pgPool.query(q.text, q.values);
    return { lastID: res.rows[0] ? res.rows[0].id : null, changes: res.rowCount };
  }
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

async function get(sql, params = []) {
  if (pgPool) {
    const q = preparePgQuery(sql, params);
    const res = await pgPool.query(q.text, q.values);
    return decryptRowContent(res.rows[0] || null);
  }
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(decryptRowContent(row));
    });
  });
}

async function all(sql, params = []) {
  if (pgPool) {
    const q = preparePgQuery(sql, params);
    const res = await pgPool.query(q.text, q.values);
    return decryptRowsContent(res.rows || []);
  }
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(decryptRowsContent(rows));
    });
  });
}

async function initTables() {
  if (pgPool) {
    console.log('[+] PostgreSQL enterprise schema is active & verified.');
    return;
  }
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'family',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      endpoint TEXT UNIQUE NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS system_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      author_id TEXT,
      author_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      is_active INTEGER DEFAULT 1
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      receiver_id TEXT,
      content TEXT NOT NULL,
      context_data TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Index for fast message lookup
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel_type, timestamp)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_direct_pair ON messages(channel_type, sender_id, receiver_id, timestamp)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_direct_reverse ON messages(channel_type, receiver_id, sender_id, timestamp)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_salon ON messages(channel_type, receiver_id, timestamp)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(receiver_id, is_read, deleted_scope)`);

  try {
    await run(`ALTER TABLE messages ADD COLUMN deleted_scope TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE messages ADD COLUMN deleted_by TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE messages ADD COLUMN deleted_at DATETIME DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE messages ADD COLUMN is_read INTEGER DEFAULT 0`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE messages ADD COLUMN is_edited INTEGER DEFAULT 0`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE messages ADD COLUMN reactions TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN is_banned INTEGER DEFAULT 0`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN recovery_pin_hash TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN backup_key_hash TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN chat_lock_pin_hash TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN hide_push_content INTEGER DEFAULT 0`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN avatar_url TEXT DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN last_active_at DATETIME DEFAULT NULL`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE users ADD COLUMN privacy_last_seen TEXT DEFAULT 'contacts'`);
  } catch (e) { }
  await run(`
    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      temp_code_hash TEXT,
      temp_code_display TEXT,
      expires_at INTEGER,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_reset_req_user ON password_reset_requests(username, status)`);
  await run(`
    CREATE TABLE IF NOT EXISTS user_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      contact_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, contact_id)
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_user_contacts_user ON user_contacts(user_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS invite_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_by TEXT DEFAULT NULL,
      used_at TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_invite_tokens_user ON invite_tokens(user_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS contact_requests (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(sender_id, receiver_id)
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_contact_req_receiver ON contact_requests(receiver_id, status)`);
  await run(`CREATE INDEX IF NOT EXISTS idx_contact_req_sender ON contact_requests(sender_id, status)`);

  // Auto-migration: Populate user_contacts from existing messages so no existing conversations are lost
  try {
    await run(`
      INSERT OR IGNORE INTO user_contacts (user_id, contact_id)
      SELECT DISTINCT sender_id, receiver_id FROM messages WHERE receiver_id IS NOT NULL AND sender_id != receiver_id
    `);
    await run(`
      INSERT OR IGNORE INTO user_contacts (user_id, contact_id)
      SELECT DISTINCT receiver_id, sender_id FROM messages WHERE receiver_id IS NOT NULL AND sender_id != receiver_id
    `);
  } catch (e) { }

  // Salons (Confidential Group Workspaces) Tables
  await run(`
    CREATE TABLE IF NOT EXISTS salons (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      icon TEXT DEFAULT '🛡️',
      created_by TEXT NOT NULL,
      avatar_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS salon_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salon_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT DEFAULT 'member',
      is_blocked INTEGER DEFAULT 0,
      last_read_at DATETIME,
      joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(salon_id, user_id)
    )
  `);
  try {
    await run(`ALTER TABLE salon_members ADD COLUMN is_blocked INTEGER DEFAULT 0`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE salon_members ADD COLUMN last_read_at DATETIME`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE salons ADD COLUMN pinned_message_id TEXT`);
  } catch (e) { }
  try {
    await run(`ALTER TABLE salons ADD COLUMN avatar_url TEXT`);
  } catch (e) { }

  await run(`
    CREATE TABLE IF NOT EXISTS polls (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      creator_id TEXT NOT NULL,
      question TEXT NOT NULL,
      options TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_polls_salon ON polls(salon_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS poll_votes (
      poll_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      option_index INTEGER NOT NULL,
      voted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(poll_id, user_id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS pinned_messages_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pinned_unique_v2 ON pinned_messages_v2(channel_type, target_id, message_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS user_locked_chats (
      user_id TEXT NOT NULL,
      channel_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, channel_type, target_id)
    )
  `);

  // Salon 6 Collaborative Modules Tables
  try {
    await run(`ALTER TABLE salons ADD COLUMN broadcast_only INTEGER DEFAULT 0`);
  } catch (e) { }

  await run(`
    CREATE TABLE IF NOT EXISTS salon_tasks (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      assigned_to TEXT,
      status TEXT DEFAULT 'todo',
      due_date DATETIME,
      last_reminder_date TEXT,
      created_by TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_salon_tasks ON salon_tasks(salon_id, status)`);
  try {
    await run(`ALTER TABLE salon_tasks ADD COLUMN last_reminder_date TEXT`);
  } catch (e) { }

  await run(`
    CREATE TABLE IF NOT EXISTS salon_threads (
      id TEXT PRIMARY KEY,
      parent_message_id TEXT NOT NULL,
      salon_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_salon_threads ON salon_threads(parent_message_id, created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS salon_decisions (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      source_message_id TEXT,
      responsible_id TEXT,
      decided_by TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_salon_decisions ON salon_decisions(salon_id, created_at)`);

  await run(`
    CREATE TABLE IF NOT EXISTS salon_finances (
      salon_id TEXT PRIMARY KEY,
      target_amount REAL DEFAULT 0,
      currency TEXT DEFAULT 'FCFA',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS salon_finance_transactions (
      id TEXT PRIMARY KEY,
      salon_id TEXT NOT NULL,
      type TEXT NOT NULL,
      member_id TEXT,
      member_name TEXT,
      amount REAL NOT NULL,
      category TEXT DEFAULT 'Autre',
      receipt_url TEXT,
      note TEXT,
      created_by TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS direct_contracts (
      id TEXT PRIMARY KEY,
      user1_id TEXT NOT NULL,
      user2_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      amount REAL DEFAULT 0,
      currency TEXT DEFAULT 'FCFA',
      deadline DATETIME,
      status TEXT DEFAULT 'pending',
      created_by TEXT NOT NULL,
      accepted_by TEXT,
      accepted_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_direct_contracts ON direct_contracts(user1_id, user2_id, status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS direct_deadlines (
      id TEXT PRIMARY KEY,
      user1_id TEXT NOT NULL,
      user2_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      due_date DATETIME NOT NULL,
      type TEXT DEFAULT 'deadline',
      status TEXT DEFAULT 'pending',
      last_reminder_date TEXT,
      created_by TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_direct_deadlines ON direct_deadlines(user1_id, user2_id, status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS direct_user_pins (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      contact_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT DEFAULT 'note',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_direct_user_pins ON direct_user_pins(user_id, contact_id)`);

  await run(`
    CREATE TABLE IF NOT EXISTS direct_payments (
      id TEXT PRIMARY KEY,
      user1_id TEXT NOT NULL,
      user2_id TEXT NOT NULL,
      contract_id TEXT,
      amount REAL NOT NULL,
      currency TEXT DEFAULT 'FCFA',
      payment_method TEXT DEFAULT 'Mobile Money',
      reference TEXT,
      receipt_url TEXT,
      note TEXT,
      paid_by TEXT NOT NULL,
      status TEXT DEFAULT 'declared',
      confirmed_by TEXT,
      confirmed_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_direct_payments ON direct_payments(user1_id, user2_id, status)`);

  await run(`
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT,
      rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      comment TEXT NOT NULL,
      is_approved INTEGER DEFAULT 1,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await run(`CREATE INDEX IF NOT EXISTS idx_reviews_approved ON reviews(is_approved, created_at DESC)`);

  console.log('[+] Database tables & indexes initialized successfully.');
}

// User Helpers
async function getUserCount() {
  const row = await get('SELECT COUNT(*) as count FROM users');
  return row ? row.count : 0;
}

async function createUser({ id, username, displayName, passwordHash, role = 'family' }) {
  return await run(
    `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (?, ?, ?, ?, ?)`,
    [id, username.toLowerCase().trim(), displayName || username, passwordHash, role]
  );
}

async function getUserByUsername(username) {
  return await get(`SELECT * FROM users WHERE username = ?`, [username.toLowerCase().trim()]);
}

async function getUserById(id) {
  return await get(`SELECT id, username, display_name, avatar_url, role, COALESCE(is_banned, 0) as is_banned, (recovery_pin_hash IS NOT NULL) as has_recovery_pin, (backup_key_hash IS NOT NULL) as has_backup_key, COALESCE(hide_push_content, 0) as hide_push_content, last_active_at, COALESCE(privacy_last_seen, 'contacts') as privacy_last_seen, created_at FROM users WHERE id = ?`, [id]);
}

async function getAllUsers() {
  return await all(`SELECT id, username, display_name, avatar_url, role, COALESCE(is_banned, 0) as is_banned, (recovery_pin_hash IS NOT NULL) as has_recovery_pin, (backup_key_hash IS NOT NULL) as has_backup_key, COALESCE(hide_push_content, 0) as hide_push_content, last_active_at, COALESCE(privacy_last_seen, 'contacts') as privacy_last_seen, created_at FROM users ORDER BY created_at ASC`);
}

async function updateUserAvatar(id, avatarUrl) {
  await run(`UPDATE users SET avatar_url = ? WHERE id = ?`, [avatarUrl || null, id]);
  return await getUserById(id);
}

async function getAllActiveAvatarUrls() {
  const rows = await all(
    'SELECT avatar_url FROM users WHERE avatar_url IS NOT NULL UNION SELECT avatar_url FROM salons WHERE avatar_url IS NOT NULL'
  );
  return (rows || []).map(r => r.avatar_url).filter(Boolean);
}

async function updateUserProfile(id, { displayName, privacyLastSeen }) {
  if (displayName !== undefined && displayName !== null) {
    await run(`UPDATE users SET display_name = ? WHERE id = ?`, [String(displayName).trim(), id]);
  }
  if (privacyLastSeen !== undefined && privacyLastSeen !== null) {
    const valid = ['contacts', 'everyone', 'nobody'].includes(privacyLastSeen) ? privacyLastSeen : 'contacts';
    await run(`UPDATE users SET privacy_last_seen = ? WHERE id = ?`, [valid, id]);
  }
  return await getUserById(id);
}

async function updateUserLastActive(id) {
  if (!id) return;
  await run(`UPDATE users SET last_active_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
}

async function updateUser(id, { username, displayName, passwordHash, role }) {
  if (passwordHash) {
    return await run(
      `UPDATE users SET username = ?, display_name = ?, password_hash = ?, role = COALESCE(?, role) WHERE id = ?`,
      [username.toLowerCase().trim(), displayName || username, passwordHash, role, id]
    );
  } else {
    return await run(
      `UPDATE users SET username = ?, display_name = ?, role = COALESCE(?, role) WHERE id = ?`,
      [username.toLowerCase().trim(), displayName || username, role, id]
    );
  }
}

async function deleteUser(id) {
  return await nukeUser(id);
}

// Push Privacy Helpers (Mode Discret)
async function getUserPushPrivacy(userId) {
  const row = await get(`SELECT COALESCE(hide_push_content, 0) as hide_push_content FROM users WHERE id = ?`, [userId]);
  return row ? Boolean(row.hide_push_content) : false;
}

async function setUserPushPrivacy(userId, hidePushContent) {
  const val = hidePushContent ? 1 : 0;
  return await run(`UPDATE users SET hide_push_content = ? WHERE id = ?`, [val, userId]);
}

// Password Recovery & PIN Helpers
async function setUserRecoveryPin(userId, pinHash) {
  return await run(`UPDATE users SET recovery_pin_hash = ? WHERE id = ?`, [pinHash, userId]);
}

async function getUserChatLockPinHash(userId) {
  const row = await get(`SELECT chat_lock_pin_hash FROM users WHERE id = ?`, [userId]);
  return row ? (row.chat_lock_pin_hash || null) : null;
}

async function setUserChatLockPinHash(userId, pinHash) {
  return await run(`UPDATE users SET chat_lock_pin_hash = ? WHERE id = ?`, [pinHash, userId]);
}

async function getLockedChatsForUser(userId) {
  try {
    const rows = await all(
      `SELECT channel_type, target_id, created_at FROM user_locked_chats WHERE user_id = ? ORDER BY created_at DESC`,
      [userId]
    );
    return (rows || []).map(r => ({
      channelType: String(r.channel_type || 'direct'),
      targetId: String(r.target_id)
    }));
  } catch (e) {
    return [];
  }
}

async function isChatLockedForUser(userId, channelType, targetId) {
  try {
    const row = await get(
      `SELECT 1 as locked FROM user_locked_chats WHERE user_id = ? AND channel_type = ? AND target_id = ?`,
      [String(userId), String(channelType), String(targetId)]
    );
    return Boolean(row);
  } catch (e) {
    return false;
  }
}

async function lockChatForUser(userId, channelType, targetId) {
  const uid = String(userId);
  const ctype = String(channelType);
  const tid = String(targetId);
  const existing = await get(
    `SELECT 1 as locked FROM user_locked_chats WHERE user_id = ? AND channel_type = ? AND target_id = ?`,
    [uid, ctype, tid]
  );
  if (existing) return true;
  await run(
    `INSERT INTO user_locked_chats (user_id, channel_type, target_id) VALUES (?, ?, ?)`,
    [uid, ctype, tid]
  );
  return true;
}

async function unlockChatForUser(userId, channelType, targetId) {
  await run(
    `DELETE FROM user_locked_chats WHERE user_id = ? AND channel_type = ? AND target_id = ?`,
    [String(userId), String(channelType), String(targetId)]
  );
  return true;
}

async function setUserBackupKey(userId, backupKeyHash) {
  return await run(`UPDATE users SET backup_key_hash = ? WHERE id = ?`, [backupKeyHash, userId]);
}

async function getUserContactsCount(userId) {
  const row = await get(
    `SELECT COUNT(*) AS cnt FROM user_contacts WHERE user_id = ? AND contact_id != ?`,
    [userId, userId]
  );
  return row ? Number(row.cnt || 0) : 0;
}

async function createApprovedTrustedResetCode(userId, username, tempCodeHash, expiresAt) {
  await run(
    `UPDATE password_reset_requests SET status = 'cancelled' WHERE user_id = ? AND status IN ('pending', 'approved')`,
    [userId]
  );
  return await run(
    `INSERT INTO password_reset_requests (user_id, username, temp_code_hash, temp_code_display, expires_at, status)
     VALUES (?, ?, ?, NULL, ?, 'approved')`,
    [userId, username.toLowerCase().trim(), tempCodeHash, expiresAt]
  );
}

async function updateUserPassword(userId, passwordHash) {
  return await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [passwordHash, userId]);
}

async function createPasswordResetRequest(userId, username) {
  // Cancel previous pending requests for this user
  await run(`UPDATE password_reset_requests SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'`, [userId]);
  return await run(
    `INSERT INTO password_reset_requests (user_id, username, status) VALUES (?, ?, 'pending')`,
    [userId, username.toLowerCase().trim()]
  );
}

async function getPendingResetRequests() {
  return await all(
    `SELECT id, user_id, username, temp_code_display, expires_at, status, created_at
     FROM password_reset_requests
     WHERE status IN ('pending', 'approved')
     ORDER BY created_at DESC
     LIMIT 50`
  );
}

async function approveResetRequest(requestId, tempCodeHash, tempCodeDisplay, expiresAt) {
  return await run(
    `UPDATE password_reset_requests
     SET temp_code_hash = ?, temp_code_display = ?, expires_at = ?, status = 'approved'
     WHERE id = ? AND status = 'pending'`,
    [tempCodeHash, tempCodeDisplay, expiresAt, requestId]
  );
}

async function getApprovedResetRequestByUsername(username) {
  const now = Date.now();
  return await get(
    `SELECT * FROM password_reset_requests
     WHERE username = ? AND status = 'approved' AND expires_at > ?
     ORDER BY id DESC LIMIT 1`,
    [username.toLowerCase().trim(), now]
  );
}

async function markResetRequestUsed(requestId) {
  return await run(`UPDATE password_reset_requests SET status = 'used' WHERE id = ?`, [requestId]);
}

// Push Subscriptions Helpers
async function saveSubscription({ userId, endpoint, p256dh, auth, platform = null }) {
  const resolvedPlatform = platform || (String(endpoint || '').startsWith('fcm:') ? 'android-fcm' : null);
  try {
    return await run(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, platform)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
        user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        platform = COALESCE(excluded.platform, push_subscriptions.platform),
        created_at = CURRENT_TIMESTAMP`,
      [userId, endpoint, p256dh, auth, resolvedPlatform]
    );
  } catch (colErr) {
    try { await run(`ALTER TABLE push_subscriptions ADD COLUMN platform TEXT DEFAULT NULL`); } catch (e2) { }
    return await run(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
        user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        created_at = CURRENT_TIMESTAMP`,
      [userId, endpoint, p256dh, auth]
    );
  }
}

async function deduplicateUserPushSubscriptions(userId) {
  if (!userId) return;
  try {
    const rows = await all(
      `SELECT id, endpoint, platform, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
      [userId]
    );
    if (!rows || rows.length <= 1) return;

    const fcmRows = rows.filter(r => String(r.endpoint || '').startsWith('fcm:'));
    const hasNativeFcm = fcmRows.length > 0;
    const idsToDelete = [];

    // Keep at most 2 newest native Android FCM tokens per user (handles multi-phone while purging reinstall ghosts)
    if (fcmRows.length > 2) {
      fcmRows.slice(2).forEach(r => idsToDelete.push(r.id));
    }

    // If user has native Android FCM, purge duplicate Android Chrome/TWA Web Push subscriptions on the same phone
    if (hasNativeFcm) {
      rows.forEach(r => {
        if (!String(r.endpoint || '').startsWith('fcm:') && (!r.platform || r.platform === 'android-web')) {
          idsToDelete.push(r.id);
        }
      });
    }

    // Also cap desktop-web / ios-web / android-web to 2 newest per platform
    const byPlatform = {};
    rows.forEach(r => {
      if (String(r.endpoint || '').startsWith('fcm:') || idsToDelete.includes(r.id)) return;
      const p = r.platform || 'web';
      byPlatform[p] = byPlatform[p] || [];
      byPlatform[p].push(r);
    });
    Object.values(byPlatform).forEach(list => {
      if (list.length > 2) {
        list.slice(2).forEach(r => idsToDelete.push(r.id));
      }
    });

    for (const delId of idsToDelete) {
      await run(`DELETE FROM push_subscriptions WHERE id = ?`, [delId]);
    }
  } catch (e) {
    console.warn('[-] deduplicateUserPushSubscriptions warning:', e.message);
  }
}

async function getSubscriptionsByUserId(userId) {
  if (!userId) return [];
  return await all(
    `SELECT endpoint, p256dh, auth, user_id, platform FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC`,
    [userId]
  );
}

async function getAdminSubscriptions() {
  return await all(`
    SELECT ps.endpoint, ps.p256dh, ps.auth, ps.user_id, ps.platform
    FROM push_subscriptions ps
    INNER JOIN users u ON ps.user_id = u.id
    WHERE u.role = 'admin'
    ORDER BY ps.created_at DESC
  `);
}

async function getAllPushSubscriptions() {
  return await all(`
    SELECT ps.endpoint, ps.p256dh, ps.auth, ps.user_id, ps.platform
    FROM push_subscriptions ps
    INNER JOIN users u ON ps.user_id = u.id
    WHERE COALESCE(u.is_banned, 0) = 0
    ORDER BY ps.created_at DESC
  `);
}

async function deleteSubscriptionByEndpoint(endpoint) {
  return await run(`DELETE FROM push_subscriptions WHERE endpoint = ?`, [endpoint]);
}

// System Announcements Helpers
async function createSystemAnnouncement({ title, content, imageUrl = null, authorId, authorName }) {
  const cleanTitle = title || 'Annonce Officielle DigiCom';
  const cleanImg = imageUrl ? String(imageUrl).trim() : null;
  let res;
  try {
    res = await run(
      `INSERT INTO system_announcements (title, content, image_url, author_id, author_name) VALUES (?, ?, ?, ?, ?)`,
      [cleanTitle, content, cleanImg, authorId || 'admin', authorName || 'Administration']
    );
  } catch (colErr) {
    try { await run(`ALTER TABLE system_announcements ADD COLUMN image_url TEXT DEFAULT NULL`); } catch (e2) { }
    res = await run(
      `INSERT INTO system_announcements (title, content, image_url, author_id, author_name) VALUES (?, ?, ?, ?, ?)`,
      [cleanTitle, content, cleanImg, authorId || 'admin', authorName || 'Administration']
    );
  }
  return {
    id: res.lastID,
    title: cleanTitle,
    content,
    image_url: cleanImg,
    author_id: authorId,
    author_name: authorName,
    created_at: new Date().toISOString()
  };
}

async function getLatestSystemAnnouncement() {
  return await get(`SELECT * FROM system_announcements WHERE is_active = 1 ORDER BY id DESC LIMIT 1`);
}

async function getActiveSystemAnnouncements(limit = 50) {
  return await all(
    `SELECT * FROM system_announcements WHERE is_active = 1 ORDER BY id ASC LIMIT ?`,
    [Number(limit) || 50]
  );
}

async function deactivateAllSystemAnnouncements() {
  return await run(`UPDATE system_announcements SET is_active = 0 WHERE is_active = 1`);
}

// Messages Helpers
async function saveMessage({ id, channelType, senderId, senderName, receiverId, content, contextData, timestamp }) {
  const contextStr = contextData ? (typeof contextData === 'string' ? contextData : JSON.stringify(contextData)) : null;
  const finalTs = timestamp ? (new Date(timestamp).toISOString()) : (new Date().toISOString());
  const encContent = encryptMessageContent(content);
  return await run(
    `INSERT OR IGNORE INTO messages (id, channel_type, sender_id, sender_name, receiver_id, content, context_data, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, channelType, senderId, senderName, receiverId || null, encContent, contextStr, finalTs]
  );
}

async function getMessages({ channelType, limit = 50, before = null, senderId = null, receiverId = null }) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 50, 100));
  const beforeClause = before ? 'AND timestamp < ?' : '';
  if (channelType === 'private') {
    const params = before ? [before, safeLimit] : [safeLimit];
    return await all(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE channel_type = 'private'
         ${beforeClause}
         ORDER BY timestamp DESC
         LIMIT ?
       ) ORDER BY timestamp ASC`,
      params
    );
  } else if (channelType === 'support') {
    if (senderId && senderId !== 'undefined' && senderId !== 'null' && String(senderId).trim() !== '') {
      const params = before ? [senderId, senderId, before, safeLimit] : [senderId, senderId, safeLimit];
      return await all(
        `SELECT * FROM (
           SELECT * FROM messages
           WHERE channel_type = 'support' AND (sender_id = ? OR receiver_id = ?)
           ${beforeClause}
           ORDER BY timestamp DESC
           LIMIT ?
         ) ORDER BY timestamp ASC`,
        params
      );
    }
    return [];
  }
  return [];
}

// Direct 1-to-1 Messages Helpers
async function getMessageById(messageId) {
  return await get(`SELECT * FROM messages WHERE id = ?`, [messageId]);
}

async function markSupportMessagesAsRead(senderId) {
  return await run(
    `UPDATE messages SET is_read = 1 WHERE channel_type = 'support' AND (sender_id = ? OR receiver_id = ?) AND is_read = 0`,
    [senderId, senderId]
  );
}

async function softDeleteMessage(messageId, scope = 'sender_only', deletedBy = 'unknown') {
  return await run(
    `UPDATE messages SET deleted_scope = ?, deleted_by = ?, deleted_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [scope, deletedBy, messageId]
  );
}

async function hardDeleteMessage(messageId) {
  return await run(`DELETE FROM messages WHERE id = ?`, [messageId]);
}

async function editMessage(messageId, senderId, newContent) {
  const msg = await get('SELECT * FROM messages WHERE id = ?', [messageId]);
  if (!msg) throw new Error('Message non trouvé');
  if (msg.sender_id !== senderId) throw new Error('Seul l\'auteur peut modifier ce message');

  // 15-minute time window check (900,000 ms)
  const msgTime = new Date(msg.timestamp).getTime();
  const now = Date.now();
  if (now - msgTime > 15 * 60 * 1000) {
    throw new Error('Délai de modification dépassé (maximum 15 minutes)');
  }

  const encContent = encryptMessageContent(newContent);
  await run(
    `UPDATE messages SET content = ?, is_edited = 1, edited_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [encContent, messageId]
  );
  return await get('SELECT * FROM messages WHERE id = ?', [messageId]);
}

async function toggleMessageReaction(messageId, userId, userName, emoji) {
  const msg = await get('SELECT * FROM messages WHERE id = ?', [messageId]);
  if (!msg) throw new Error('Message non trouvé');

  let reactionsObj = {};
  if (msg.reactions) {
    try {
      reactionsObj = JSON.parse(msg.reactions);
    } catch (e) {
      reactionsObj = {};
    }
  }

  // If user already reacted with the exact same emoji, remove it (toggle off)
  let action = 'added';
  if (reactionsObj[userId] && reactionsObj[userId].emoji === emoji) {
    delete reactionsObj[userId];
    action = 'removed';
  } else {
    // Add/Update user's reaction
    reactionsObj[userId] = { emoji, userName, timestamp: new Date().toISOString() };
    action = 'added';
  }

  const updatedReactionsJson = Object.keys(reactionsObj).length > 0 ? JSON.stringify(reactionsObj) : null;
  await run(`UPDATE messages SET reactions = ? WHERE id = ?`, [updatedReactionsJson, messageId]);

  return {
    messageId,
    action,
    reactions: reactionsObj,
    reactionsJson: updatedReactionsJson,
    msg
  };
}

async function getDirectMessages(userA, userB, userRole = 'family', limit = 20, before = null) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 100));
  const beforeClause = before ? 'AND timestamp < ?' : '';
  const baseParams = [userA, userB, userB, userA];
  if (userRole === 'admin') {
    // Admin sees all messages, including soft-deleted ones with audit flag
    const params = before ? [...baseParams, before, safeLimit] : [...baseParams, safeLimit];
    return await all(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE channel_type = 'private'
           AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
           AND (deleted_scope IS NULL OR deleted_scope != 'all')
           ${beforeClause}
         ORDER BY timestamp DESC
         LIMIT ?
       ) ORDER BY timestamp ASC`,
      params
    );
  } else {
    // Members see active messages + messages not deleted for current user
    const params = before ? [userA, userB, userB, userA, userA, userA, before, safeLimit] : [userA, userB, userB, userA, userA, userA, safeLimit];
    return await all(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE channel_type = 'private'
           AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
           AND (deleted_scope IS NULL OR (deleted_scope = 'sender_only' AND sender_id != ?) OR (deleted_scope = 'receiver_only' AND receiver_id != ?))
           ${beforeClause}
         ORDER BY timestamp DESC
         LIMIT ?
       ) ORDER BY timestamp ASC`,
      params
    );
  }
}

async function getUnreadCountsForUser(userId) {
  const uStr = String(userId);
  const uClean = uStr.replace(/^admin_/, '');
  const rows = await all(
    `SELECT sender_id, COUNT(*) as unread_count
     FROM messages
     WHERE channel_type = 'private'
       AND (receiver_id = ? OR receiver_id = ? OR receiver_id = ?) 
       AND sender_id != ? AND sender_id != ? AND sender_id != ?
       AND is_read = 0 
       AND (deleted_scope IS NULL OR deleted_scope != 'all')
     GROUP BY sender_id`,
    [uStr, uClean, `admin_${uClean}`, uStr, uClean, `admin_${uClean}`]
  );
  const counts = {};
  rows.forEach(r => {
    counts[r.sender_id] = Number(r.unread_count) || 0;
  });
  return counts;
}

async function markMessagesAsRead(receiverId, senderId) {
  const rStr = String(receiverId);
  const rClean = rStr.replace(/^admin_/, '');
  const sStr = String(senderId);
  const sClean = sStr.replace(/^admin_/, '');
  return await run(
    `UPDATE messages SET is_read = 1 
     WHERE (receiver_id = ? OR receiver_id = ? OR receiver_id = ?) 
       AND (sender_id = ? OR sender_id = ? OR sender_id = ?) 
       AND is_read = 0`,
    [rStr, rClean, `admin_${rClean}`, sStr, sClean, `admin_${sClean}`]
  );
}

async function addContact(userId, contactId) {
  if (!userId || !contactId || userId === contactId) return;
  await run(`INSERT OR IGNORE INTO user_contacts (user_id, contact_id) VALUES (?, ?)`, [userId, contactId]);
  await run(`INSERT OR IGNORE INTO user_contacts (user_id, contact_id) VALUES (?, ?)`, [contactId, userId]);
}

async function removeContact(userId, contactId) {
  await run(`DELETE FROM user_contacts WHERE (user_id = ? AND contact_id = ?) OR (user_id = ? AND contact_id = ?)`, [userId, contactId, contactId, userId]);
}

async function searchUsers(query, currentUserId) {
  const searchTerm = `%${query.toLowerCase().trim()}%`;
  return await all(
    `SELECT u.id, u.username, u.display_name, u.role,
            CASE WHEN uc.contact_id IS NOT NULL THEN 1 ELSE 0 END as is_contact
     FROM users u
     LEFT JOIN user_contacts uc ON (uc.user_id = ? AND uc.contact_id = u.id)
     WHERE u.id != ?
       AND (LOWER(u.username) LIKE ? OR LOWER(u.display_name) LIKE ?)
     ORDER BY is_contact DESC, u.display_name ASC
     LIMIT 20`,
    [currentUserId, currentUserId, searchTerm, searchTerm]
  );
}

async function areUsersContacts(userAId, userBId) {
  if (!userAId || !userBId || userAId === userBId) return false;
  const aStr = String(userAId);
  const bStr = String(userBId);
  const aClean = aStr.replace(/^admin_/, '');
  const bClean = bStr.replace(/^admin_/, '');
  const row = await get(
    `SELECT 1 FROM user_contacts 
     WHERE (user_id IN (?, ?, ?, 'admin') AND contact_id IN (?, ?, ?, 'admin'))
     LIMIT 1`,
    [aStr, aClean, `admin_${aClean}`, bStr, bClean, `admin_${bClean}`]
  );
  return Boolean(row);
}

async function searchInChatMessages(userId, contactId, salonId, query, userRole = 'family', limit = 20) {
  if (!query || typeof query !== 'string') return [];
  const cleanQuery = query.trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 50));

  let candidateMessages = [];
  if (salonId) {
    candidateMessages = await all(
      `SELECT m.*, u.display_name as sender_name
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.channel_type = 'salon'
         AND m.receiver_id = ?
         AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
       ORDER BY m.timestamp DESC
       LIMIT 500`,
      [String(salonId)]
    );
  } else if (contactId) {
    const aStr = String(userId);
    const aClean = aStr.replace(/^admin_/, '');
    const bStr = String(contactId);
    const bClean = bStr.replace(/^admin_/, '');
    candidateMessages = await all(
      `SELECT m.*, u.display_name as sender_name
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.channel_type = 'private'
         AND (
           ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
           OR
           ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
         )
         AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
       ORDER BY m.timestamp DESC
       LIMIT 500`,
      [
        aStr, aClean, `admin_${aClean}`,
        bStr, bClean, `admin_${bClean}`,
        bStr, bClean, `admin_${bClean}`,
        aStr, aClean, `admin_${aClean}`
      ]
    );
  }

  const matches = [];
  for (const m of candidateMessages) {
    if (m && typeof m.content === 'string' && m.content.toLowerCase().includes(cleanQuery)) {
      matches.push(m);
      if (matches.length >= safeLimit) break;
    }
  }
  return matches;
}

async function getMessageContext(messageId, userId, userRole = 'family', beforeCount = 10, afterCount = 10) {
  if (!messageId) return null;
  const msg = await get(
    `SELECT m.*, u.display_name as sender_name
     FROM messages m
     LEFT JOIN users u ON u.id = m.sender_id
     WHERE m.id = ? AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')`,
    [String(messageId)]
  );
  if (!msg) return null;

  if (msg.channel_type === 'private') {
    const aStr = String(userId);
    const aClean = aStr.replace(/^admin_/, '');
    const sStr = String(msg.sender_id);
    const rStr = String(msg.receiver_id);
    const isSender = (sStr === aStr || sStr === aClean || sStr === `admin_${aClean}`);
    const isReceiver = (rStr === aStr || rStr === aClean || rStr === `admin_${aClean}`);
    if (!isSender && !isReceiver && userRole !== 'admin') {
      return null;
    }

    const contactId = isSender ? msg.receiver_id : msg.sender_id;
    const bStr = String(contactId);
    const bClean = bStr.replace(/^admin_/, '');

    const beforeMsgs = await all(
      `SELECT * FROM (
         SELECT m.*, u.display_name as sender_name
         FROM messages m
         LEFT JOIN users u ON u.id = m.sender_id
         WHERE m.channel_type = 'private'
           AND (
             ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
             OR
             ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
           )
           AND m.timestamp < ?
           AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
         ORDER BY m.timestamp DESC
         LIMIT ?
       ) ORDER BY timestamp ASC`,
      [
        aStr, aClean, `admin_${aClean}`,
        bStr, bClean, `admin_${bClean}`,
        bStr, bClean, `admin_${bClean}`,
        aStr, aClean, `admin_${aClean}`,
        msg.timestamp,
        beforeCount
      ]
    );

    const afterMsgs = await all(
      `SELECT m.*, u.display_name as sender_name
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.channel_type = 'private'
         AND (
           ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
           OR
           ((m.sender_id IN (?, ?, ?)) AND (m.receiver_id IN (?, ?, ?)))
         )
         AND m.timestamp > ?
         AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
       ORDER BY m.timestamp ASC
       LIMIT ?`,
      [
        aStr, aClean, `admin_${aClean}`,
        bStr, bClean, `admin_${bClean}`,
        bStr, bClean, `admin_${bClean}`,
        aStr, aClean, `admin_${aClean}`,
        msg.timestamp,
        afterCount
      ]
    );

    return {
      channelType: 'private',
      targetId: bStr,
      targetMessageId: msg.id,
      messages: [...(beforeMsgs || []), msg, ...(afterMsgs || [])]
    };
  } else if (msg.channel_type === 'salon') {
    const salonId = String(msg.receiver_id);
    if (userRole !== 'admin') {
      const row = await get(
        `SELECT role FROM salon_members WHERE salon_id = ? AND user_id = ? AND (is_blocked = 0 OR is_blocked IS NULL)`,
        [salonId, String(userId)]
      );
      if (!row) return null;
    }

    const beforeMsgs = await all(
      `SELECT * FROM (
         SELECT m.*, u.display_name as sender_name
         FROM messages m
         LEFT JOIN users u ON u.id = m.sender_id
         WHERE m.channel_type = 'salon'
           AND m.receiver_id = ?
           AND m.timestamp < ?
           AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
         ORDER BY m.timestamp DESC
         LIMIT ?
       ) ORDER BY timestamp ASC`,
      [salonId, msg.timestamp, beforeCount]
    );

    const afterMsgs = await all(
      `SELECT m.*, u.display_name as sender_name
       FROM messages m
       LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.channel_type = 'salon'
         AND m.receiver_id = ?
         AND m.timestamp > ?
         AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
       ORDER BY m.timestamp ASC
       LIMIT ?`,
      [salonId, msg.timestamp, afterCount]
    );

    return {
      channelType: 'salon',
      targetId: salonId,
      targetMessageId: msg.id,
      messages: [...(beforeMsgs || []), msg, ...(afterMsgs || [])]
    };
  }
  return null;
}

async function getUserByExactUsername(username) {
  if (!username) return null;
  const clean = username.toLowerCase().trim().replace(/^@/, '');
  return await get(`SELECT id, username, display_name, avatar_url, role, created_at FROM users WHERE LOWER(username) = ?`, [clean]);
}

async function createContactRequest(senderId, receiverId) {
  if (!senderId || !receiverId || senderId === receiverId) {
    throw new Error('Action non valide');
  }
  const isAlready = await areUsersContacts(senderId, receiverId);
  if (isAlready) {
    throw new Error('Cet utilisateur est déjà dans vos contacts');
  }

  // Check if there is an inverse pending request
  const inverse = await get(
    `SELECT * FROM contact_requests WHERE sender_id = ? AND receiver_id = ? AND status = 'pending'`,
    [receiverId, senderId]
  );
  if (inverse) {
    await addContact(senderId, receiverId);
    await run(`UPDATE contact_requests SET status = 'accepted' WHERE id = ?`, [inverse.id]);
    return { autoAccepted: true, requestId: inverse.id };
  }

  const reqId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
  await run(
    `INSERT INTO contact_requests (id, sender_id, receiver_id, status, created_at)
     VALUES (?, ?, ?, 'pending', CURRENT_TIMESTAMP)
     ON CONFLICT(sender_id, receiver_id) DO UPDATE SET status = 'pending', created_at = CURRENT_TIMESTAMP`,
    [reqId, senderId, receiverId]
  );
  return { autoAccepted: false, requestId: reqId };
}

async function getPendingContactRequests(receiverId) {
  return await all(
    `SELECT cr.id as request_id, cr.created_at, u.id as sender_id, u.username, u.display_name, u.avatar_url, u.role
     FROM contact_requests cr
     JOIN users u ON cr.sender_id = u.id
     WHERE cr.receiver_id = ? AND cr.status = 'pending'
     ORDER BY cr.created_at DESC`,
    [receiverId]
  );
}

async function getContactRequestById(requestId) {
  return await get(`SELECT * FROM contact_requests WHERE id = ?`, [requestId]);
}

async function acceptContactRequest(requestId, receiverId) {
  const req = await get(
    `SELECT * FROM contact_requests WHERE id = ? AND receiver_id = ?`,
    [requestId, receiverId]
  );
  if (!req) throw new Error('Demande introuvable');
  if (req.status === 'accepted') return req;

  await addContact(req.sender_id, req.receiver_id);
  await run(`UPDATE contact_requests SET status = 'accepted' WHERE id = ?`, [requestId]);
  return req;
}

async function rejectContactRequest(requestId, receiverId) {
  const req = await get(
    `SELECT * FROM contact_requests WHERE id = ? AND receiver_id = ?`,
    [requestId, receiverId]
  );
  if (!req) throw new Error('Demande introuvable');
  await run(`UPDATE contact_requests SET status = 'rejected' WHERE id = ?`, [requestId]);
  return req;
}

async function getContactsForUser(currentUserId, currentUserRole = 'family') {
  const contacts = await all(
    `SELECT sub.id, sub.username, sub.display_name, sub.avatar_url, sub.role, sub.created_at, sub.last_active_at, sub.privacy_last_seen,
            sub.last_message, sub.last_message_time, sub.last_sender_id, sub.last_is_read
     FROM (
       SELECT DISTINCT 
          u.id, u.username, u.display_name, u.avatar_url, u.role, u.created_at, u.last_active_at, COALESCE(u.privacy_last_seen, 'contacts') AS privacy_last_seen,
          m.content AS last_message,
          m.timestamp AS last_message_time,
          m.sender_id AS last_sender_id,
          m.is_read AS last_is_read,
          COALESCE(m.timestamp, u.created_at) AS sort_time
        FROM users u
        INNER JOIN user_contacts uc ON uc.contact_id = u.id
        LEFT JOIN messages m ON m.id = (
          SELECT id FROM messages
          WHERE channel_type = 'private'
            AND ((sender_id = ? AND receiver_id = u.id) OR (sender_id = u.id AND receiver_id = ?))
            AND (deleted_scope IS NULL OR deleted_scope != 'all')
          ORDER BY timestamp DESC
          LIMIT 1
        )
        WHERE uc.user_id = ? AND u.id != ?
     ) sub
     ORDER BY sub.sort_time DESC`,
    [currentUserId, currentUserId, currentUserId, currentUserId]
  );

  const unreadCounts = await getUnreadCountsForUser(currentUserId);
  return contacts.map(c => ({
    ...c,
    unreadCount: unreadCounts[c.id] || 0
  }));
}

async function getSupportConversations() {
  return await all(`
    WITH latest_support AS (
      SELECT 
        CASE 
          WHEN sender_id = 'admin' OR sender_id LIKE 'admin_%' THEN receiver_id 
          ELSE sender_id 
        END AS thread_id,
        MAX(CASE WHEN sender_id NOT LIKE 'admin%' AND sender_id != 'admin' THEN sender_name ELSE '' END) AS sender_name,
        MAX(CASE WHEN context_data IS NOT NULL AND context_data != '' THEN context_data END) AS context_data,
        MAX(timestamp) AS last_activity,
        COUNT(*) AS message_count,
        SUM(CASE WHEN (sender_id NOT LIKE 'admin%' AND sender_id != 'admin') AND (is_read = 0 OR is_read IS NULL) THEN 1 ELSE 0 END) AS unread_count
      FROM messages
      WHERE channel_type = 'support' AND (deleted_scope IS NULL OR deleted_scope != 'all')
      GROUP BY 
        CASE 
          WHEN sender_id = 'admin' OR sender_id LIKE 'admin_%' THEN receiver_id 
          ELSE sender_id 
        END
    )
    SELECT 
      ls.thread_id AS sender_id,
      ls.sender_name,
      ls.context_data,
      ls.last_activity,
      ls.message_count,
      ls.unread_count,
      m.content AS last_message,
      m.timestamp AS last_message_at,
      m.sender_id AS last_sender_id,
      m.is_read AS last_is_read
    FROM latest_support ls
    JOIN messages m ON m.id = (
      SELECT id FROM messages 
      WHERE channel_type = 'support' 
        AND (deleted_scope IS NULL OR deleted_scope != 'all')
        AND (sender_id = ls.thread_id OR receiver_id = ls.thread_id)
      ORDER BY timestamp DESC 
      LIMIT 1
    )
    WHERE ls.thread_id IS NOT NULL AND ls.thread_id != ''
    ORDER BY ls.last_activity DESC
  `);
}

async function clearSupportMessages(threadId, deletedBy) {
  return await run(
    `UPDATE messages 
     SET deleted_scope = 'all', deleted_by = ?, deleted_at = CURRENT_TIMESTAMP 
     WHERE channel_type = 'support' 
     AND (sender_id = ? OR receiver_id = ?)`,
    [deletedBy, threadId, threadId]
  );
}

async function createSalon({ id, name, description, icon, created_by, memberIds = [] }) {
  await run(
    `INSERT INTO salons (id, name, description, icon, created_by) VALUES (?, ?, ?, ?, ?)`,
    [id, name, description || '', icon || '🛡️', created_by]
  );
  // Add creator as creator role
  await addSalonMember(id, created_by, 'creator');
  for (const mid of memberIds) {
    if (mid && mid !== created_by) {
      await addSalonMember(id, mid, 'member');
    }
  }
  return await getSalonById(id);
}

async function getSalonsForUser(userId) {
  return await all(
    `SELECT sub.*
     FROM (
       SELECT s.*, sm.role as my_role, sm.last_read_at,
          (SELECT COUNT(*) FROM salon_members WHERE salon_id = s.id) as member_count,
          m.timestamp as last_activity,
          m.content as last_message,
          m.sender_id as last_sender_id,
          m.sender_name as last_sender_name,
          CASE
            WHEN m.id IS NOT NULL AND EXISTS (
              SELECT 1 FROM salon_message_reads smr WHERE smr.message_id = m.id
            ) THEN 1
            ELSE COALESCE(m.is_read, 0)
          END as last_is_read,
          (SELECT COUNT(*) FROM messages 
            WHERE channel_type = 'salon' 
              AND receiver_id = s.id 
              AND sender_id != ? 
              AND (deleted_scope IS NULL OR deleted_scope != 'all')
              AND timestamp > COALESCE(sm.last_read_at, sm.joined_at, CURRENT_TIMESTAMP)
           ) as unread_count
        FROM salons s
        JOIN salon_members sm ON s.id = sm.salon_id
        LEFT JOIN messages m ON m.id = (
          SELECT id FROM messages
          WHERE channel_type = 'salon'
            AND receiver_id = s.id
            AND (deleted_scope IS NULL OR deleted_scope != 'all')
          ORDER BY timestamp DESC
          LIMIT 1
        )
        WHERE sm.user_id = ?
     ) sub
     ORDER BY COALESCE(sub.last_activity, sub.created_at) DESC`,
    [userId, userId]
  );
}

async function getSalonById(salonId) {
  return await get(`SELECT * FROM salons WHERE id = ?`, [salonId]);
}

async function updateSalonAvatar(salonId, avatarUrl) {
  await run(`UPDATE salons SET avatar_url = ? WHERE id = ?`, [avatarUrl, salonId]);
  return await getSalonById(salonId);
}

async function getSalonMembers(salonId) {
  return await all(
    `SELECT u.id, u.username, u.display_name, u.avatar_url, u.role as global_role, sm.role as salon_role, COALESCE(sm.is_blocked, 0) as is_blocked, sm.joined_at
     FROM salon_members sm
     JOIN users u ON sm.user_id = u.id
     WHERE sm.salon_id = ?
     ORDER BY CASE WHEN sm.role = 'creator' THEN 0 ELSE 1 END, u.display_name ASC`,
    [salonId]
  );
}

async function isSalonAdmin(salonId, userId) {
  const user = await getUserById(userId);
  if (user && (user.role === 'admin' || user.role === 'superadmin')) return true;
  const salon = await getSalonById(salonId);
  if (salon && String(salon.created_by) === String(userId)) return true;
  const member = await get(
    `SELECT role FROM salon_members WHERE salon_id = ? AND user_id = ?`,
    [salonId, userId]
  );
  return Boolean(member && (member.role === 'creator' || member.role === 'admin'));
}

async function addSalonMember(salonId, userId, role = 'member') {
  const now = new Date().toISOString();
  await run(
    `INSERT OR IGNORE INTO salon_members (salon_id, user_id, role, is_blocked, last_read_at) VALUES (?, ?, ?, 0, ?)`,
    [salonId, userId, role, now]
  );
}

async function removeSalonMember(salonId, userId) {
  await run(
    `DELETE FROM salon_members WHERE salon_id = ? AND user_id = ?`,
    [salonId, userId]
  );
}

async function blockSalonMember(salonId, userId, isBlocked = 1) {
  await run(
    `UPDATE salon_members SET is_blocked = ? WHERE salon_id = ? AND user_id = ?`,
    [isBlocked ? 1 : 0, salonId, userId]
  );
}

async function updateSalonMemberRole(salonId, userId, newRole) {
  await run(
    `UPDATE salon_members SET role = ? WHERE salon_id = ? AND user_id = ?`,
    [newRole, salonId, userId]
  );
}

async function isSalonCreator(salonId, userId) {
  const user = await getUserById(userId);
  if (user && (user.role === 'superadmin')) return true;
  const salon = await getSalonById(salonId);
  return salon && String(salon.created_by) === String(userId);
}

async function isSalonMemberBlocked(salonId, userId) {
  const row = await get(
    `SELECT is_blocked, role FROM salon_members WHERE salon_id = ? AND user_id = ?`,
    [salonId, userId]
  );
  if (!row) return false;
  return Boolean(row.is_blocked === 1 || row.role === 'blocked');
}

async function updateSalonInfo(salonId, { name, description, icon }) {
  await run(
    `UPDATE salons SET name = ?, description = ?, icon = ? WHERE id = ?`,
    [name, description, icon || '🛡️', salonId]
  );
  return await getSalonById(salonId);
}

async function deleteSalon(salonId) {
  await run(`DELETE FROM salon_message_reads WHERE salon_id = ?`, [salonId]);
  await run(`DELETE FROM messages WHERE channel_type = 'salon' AND receiver_id = ?`, [salonId]);
  await run(`DELETE FROM salon_members WHERE salon_id = ?`, [salonId]);
  await run(`DELETE FROM salons WHERE id = ?`, [salonId]);
}

async function markSalonMessagesAsRead(salonId, userId) {
  let readMs = Date.now();
  try {
    const latest = await get(
      `SELECT timestamp FROM messages
       WHERE channel_type = 'salon' AND receiver_id = ? AND (deleted_scope IS NULL OR deleted_scope != 'all')
       ORDER BY timestamp DESC LIMIT 1`,
      [salonId]
    );
    if (latest && latest.timestamp) {
      const latestMs = new Date(latest.timestamp).getTime();
      if (!Number.isNaN(latestMs) && latestMs > readMs) {
        readMs = latestMs + 1;
      }
    }
  } catch (e) { }
  const now = new Date(readMs).toISOString();
  await run(
    `UPDATE salon_members SET last_read_at = ? WHERE salon_id = ? AND user_id = ?`,
    [now, salonId, userId]
  );
  await run(
    `INSERT OR IGNORE INTO salon_message_reads (salon_id, message_id, user_id, read_at)
     SELECT receiver_id, id, ?, ?
     FROM messages
     WHERE channel_type = 'salon' AND receiver_id = ? AND sender_id != ? AND (deleted_scope IS NULL OR deleted_scope != 'all')`,
    [userId, now, salonId, userId]
  );
}

async function markSalonMessageReadByMembers(salonId, messageId, userIds) {
  if (!Array.isArray(userIds) || userIds.length === 0) return;
  const now = new Date().toISOString();
  for (const uid of userIds) {
    await run(
      `INSERT OR IGNORE INTO salon_message_reads (salon_id, message_id, user_id, read_at) VALUES (?, ?, ?, ?)`,
      [salonId, messageId, uid, now]
    );
    await run(
      `UPDATE salon_members SET last_read_at = ? WHERE salon_id = ? AND user_id = ?`,
      [now, salonId, uid]
    );
  }
}

async function getSalonMessages(salonId, limit = 20, before = null) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 20, 500));
  const beforeClause = before ? 'AND m.timestamp < ?' : '';
  const params = before ? [salonId, before, safeLimit] : [salonId, safeLimit];
  return await all(
    `SELECT * FROM (
       SELECT m.*,
         CASE WHEN (SELECT COUNT(*) FROM salon_message_reads smr WHERE smr.message_id = m.id) > 0 THEN 1 ELSE 0 END as is_read,
         (SELECT COUNT(*) FROM salon_message_reads smr WHERE smr.message_id = m.id) as read_count
       FROM messages m
       WHERE m.channel_type = 'salon' AND m.receiver_id = ? AND (m.deleted_scope IS NULL OR m.deleted_scope != 'all')
       ${beforeClause}
       ORDER BY m.timestamp DESC LIMIT ?
     ) ORDER BY timestamp ASC`,
    params
  );
}

async function getSalonMessageReaders(salonId, messageId) {
  return await all(
    `SELECT smr.user_id, smr.read_at, u.username, u.display_name, u.role
     FROM salon_message_reads smr
     LEFT JOIN users u ON u.id = smr.user_id
     WHERE smr.salon_id = ? AND smr.message_id = ?
     ORDER BY smr.read_at ASC`,
    [salonId, messageId]
  );
}

// Collaborative Salon Helpers: Polls, Pinned Messages & Salon Files
async function createPoll({ id, salonId, creatorId, question, options }) {
  const optionsJson = JSON.stringify(options);
  await run(
    `INSERT INTO polls (id, salon_id, creator_id, question, options) VALUES (?, ?, ?, ?, ?)`,
    [id, salonId, creatorId, question, optionsJson]
  );
  return await getPollById(id);
}

async function getPollById(pollId) {
  const poll = await get(`SELECT * FROM polls WHERE id = ?`, [pollId]);
  if (!poll) return null;
  const votes = await all(`SELECT user_id, option_index FROM poll_votes WHERE poll_id = ?`, [pollId]);
  try {
    poll.options = JSON.parse(poll.options || '[]');
  } catch (e) {
    poll.options = [];
  }
  poll.votes = votes || [];
  return poll;
}

async function votePoll(pollId, userId, optionIndex) {
  await run(
    `INSERT INTO poll_votes (poll_id, user_id, option_index) VALUES (?, ?, ?)
     ON CONFLICT(poll_id, user_id) DO UPDATE SET option_index = excluded.option_index`,
    [pollId, userId, parseInt(optionIndex, 10)]
  );
  return await getPollById(pollId);
}

async function setSalonPinnedMessage(salonId, messageId) {
  return setUniversalPinnedMessage('salon', salonId, messageId);
}

async function setUniversalPinnedMessage(channelType, targetId, messageId, action = 'pin') {
  if (action === 'unpin') {
    if (messageId) {
      await run(`DELETE FROM pinned_messages_v2 WHERE channel_type = ? AND target_id = ? AND message_id = ?`, [channelType, targetId, messageId]);
    } else {
      await run(`DELETE FROM pinned_messages_v2 WHERE channel_type = ? AND target_id = ?`, [channelType, targetId]);
    }
  } else if (messageId) {
    // Check existing count for this conversation
    const existing = await all(
      `SELECT id, message_id FROM pinned_messages_v2 WHERE channel_type = ? AND target_id = ? ORDER BY updated_at ASC`,
      [channelType, targetId]
    );

    const isAlreadyPinned = existing.some(row => row.message_id === messageId);
    if (!isAlreadyPinned) {
      // Limit to 5 pinned messages max with anti-disappearance protection (no silent auto-delete)
      if (existing.length >= 5) {
        const limitErr = new Error('LIMIT_REACHED');
        limitErr.code = 'LIMIT_REACHED';
        throw limitErr;
      }
      await run(
        `INSERT INTO pinned_messages_v2 (channel_type, target_id, message_id, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        [channelType, targetId, messageId]
      );
    } else {
      await run(
        `UPDATE pinned_messages_v2 SET updated_at = CURRENT_TIMESTAMP WHERE channel_type = ? AND target_id = ? AND message_id = ?`,
        [channelType, targetId, messageId]
      );
    }
  }

  return await getUniversalPinnedMessages(channelType, targetId);
}

async function getUniversalPinnedMessages(channelType, targetId) {
  const rows = await all(
    `SELECT pm.message_id, pm.updated_at, m.*
     FROM pinned_messages_v2 pm
     JOIN messages m ON pm.message_id = m.id
     WHERE pm.channel_type = ? AND pm.target_id = ?
     ORDER BY pm.updated_at DESC
     LIMIT 5`,
    [channelType, targetId]
  );
  return rows || [];
}

async function getSalonMediaFiles(salonId) {
  const msgs = await all(
    `SELECT id, sender_id, sender_name, content, timestamp
     FROM messages
     WHERE channel_type = 'salon' 
       AND receiver_id = ? 
       AND (deleted_scope IS NULL OR deleted_scope != 'all')
     ORDER BY timestamp DESC`,
    [salonId]
  );

  const files = [];
  for (const m of msgs) {
    let parsed = null;
    if (typeof m.content === 'object' && m.content !== null) {
      parsed = m.content;
    } else if (typeof m.content === 'string') {
      try {
        parsed = JSON.parse(m.content);
      } catch (e) { }
    }

    if (parsed && (parsed.url || parsed.fileUrl)) {
      if (parsed.type === 'sticker') continue;
      const url = parsed.url || parsed.fileUrl;
      const fileName = parsed.fileName || parsed.name || (typeof url === 'string' ? url.split('/').pop() : 'Fichier');
      let mediaType = parsed.type || 'file';
      let fileType = parsed.mimeType || parsed.fileType || parsed.type || 'file';

      const checkStr = `${url || ''} ${fileName || ''}`.toLowerCase();
      if (/\.(jpg|jpeg|png|webp|gif|svg)(\?|$)/i.test(checkStr) || mediaType === 'image') {
        mediaType = 'image';
        if (fileType === 'file' || fileType === 'image') fileType = 'image/webp';
      } else if (/\.(mp4|webm|mov|mkv)(\?|$)/i.test(checkStr) || mediaType === 'video') {
        mediaType = 'video';
        if (fileType === 'file' || fileType === 'video') fileType = 'video/mp4';
      } else if (/\.(mp3|wav|ogg|m4a|weba|aac)(\?|$)/i.test(checkStr) || mediaType === 'audio' || mediaType === 'voice') {
        mediaType = 'audio';
        if (fileType === 'file' || fileType === 'audio') fileType = 'audio/webm';
      } else if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|csv|zip|rar|7z)(\?|$)/i.test(checkStr) || mediaType === 'file' || mediaType === 'pdf') {
        mediaType = 'doc';
        if (fileType === 'file') fileType = 'application/document';
      }

      files.push({
        id: m.id,
        sender_id: m.sender_id,
        sender_name: m.sender_name,
        content: parsed.text || fileName || m.content,
        file_url: url,
        file_name: fileName,
        file_size: parsed.fileSize || parsed.size || null,
        file_type: fileType,
        media_type: mediaType,
        timestamp: m.timestamp
      });
    }
  }
  return files;
}

// ----------------------------------------------------
// SuperAdmin Control Functions
// ----------------------------------------------------
async function banUser(userId, banState = 1) {
  await run(`UPDATE users SET is_banned = ? WHERE id = ?`, [banState ? 1 : 0, userId]);
  return { success: true, userId, is_banned: banState ? 1 : 0 };
}

async function getAllUsersForAdmin() {
  return await all(`
    SELECT id, username, display_name, avatar_url, role, COALESCE(is_banned, 0) as is_banned, created_at
    FROM users
    ORDER BY created_at DESC
  `);
}

async function getAdminMetrics() {
  const isPg = Boolean(pgPool);
  const todayCondition = isPg
    ? `timestamp >= CURRENT_DATE`
    : `datetime(timestamp) >= datetime('now', 'start of day')`;

  const parseCount = (row) => (row && row.total != null ? (parseInt(row.total, 10) || 0) : 0);

  const userCount = await get(`SELECT COUNT(*) as total FROM users WHERE COALESCE(is_banned, 0) = 0`);
  const bannedCount = await get(`SELECT COUNT(*) as total FROM users WHERE is_banned = 1`);
  const salonCount = await get(`SELECT COUNT(*) as total FROM salons WHERE id NOT LIKE 'test_salon_%'`);
  const totalSalonsRaw = await get(`SELECT COUNT(*) as total FROM salons`);

  const msgCount = await get(`SELECT COUNT(*) as total FROM messages WHERE (deleted_scope IS NULL OR deleted_scope != 'all')`);
  const todayMsgCount = await get(`SELECT COUNT(*) as total FROM messages WHERE (deleted_scope IS NULL OR deleted_scope != 'all') AND ${todayCondition}`);

  const directMsgCount = await get(`SELECT COUNT(*) as total FROM messages WHERE channel_type IN ('direct', 'private') AND (deleted_scope IS NULL OR deleted_scope != 'all')`);
  const salonMsgCount = await get(`SELECT COUNT(*) as total FROM messages WHERE channel_type = 'salon' AND (deleted_scope IS NULL OR deleted_scope != 'all')`);
  const supportMsgCount = await get(`SELECT COUNT(*) as total FROM messages WHERE channel_type = 'support' AND (deleted_scope IS NULL OR deleted_scope != 'all')`);

  const sosTicketsCount = await get(`SELECT COUNT(DISTINCT CASE WHEN sender_id = 'admin' OR sender_id LIKE 'admin_%' THEN receiver_id ELSE sender_id END) as total FROM messages WHERE channel_type = 'support' AND (deleted_scope IS NULL OR deleted_scope != 'all')`);

  return {
    total_users: parseCount(userCount),
    banned_users: parseCount(bannedCount),
    total_salons: parseCount(salonCount),
    total_salons_raw: parseCount(totalSalonsRaw),
    total_messages: parseCount(msgCount),
    today_messages: parseCount(todayMsgCount),
    direct_messages: parseCount(directMsgCount),
    salon_messages: parseCount(salonMsgCount),
    support_messages: parseCount(supportMsgCount),
    sos_tickets_count: parseCount(sosTicketsCount)
  };
}

async function nukeUser(userId) {
  const targetUser = await getUserById(userId);
  const msgs = await all(`
    SELECT content, context_data FROM messages 
    WHERE sender_id = ? OR receiver_id = ?
  `, [userId, userId]);

  const filesSet = new Set();
  const collectUploads = (str) => {
    if (str && typeof str === 'string' && str.includes('/uploads/')) {
      const matches = str.match(/\/uploads\/[a-zA-Z0-9_\-.]+/g);
      if (matches) matches.forEach(m => filesSet.add(m));
    }
  };

  if (targetUser && targetUser.avatar_url) {
    collectUploads(targetUser.avatar_url);
  }
  msgs.forEach(m => {
    collectUploads(m.content);
    collectUploads(m.context_data);
  });

  try {
    const payments = await all(`SELECT receipt_url FROM direct_payments WHERE user1_id = ? OR user2_id = ?`, [userId, userId]);
    (payments || []).forEach(p => collectUploads(p.receipt_url));
  } catch (e) { }

  // Clean up all child tables referencing this user across PostgreSQL / SQLite
  const safeRun = async (sql, params) => {
    try { await run(sql, params); } catch (e) { console.warn('[-] nukeUser cleanup step warning:', e.message); }
  };

  await safeRun(`DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM user_contacts WHERE user_id = ? OR contact_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM contact_requests WHERE sender_id = ? OR receiver_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM push_subscriptions WHERE user_id = ?`, [userId]);
  await safeRun(`DELETE FROM password_reset_requests WHERE user_id = ?`, [userId]);
  await safeRun(`DELETE FROM salon_members WHERE user_id = ?`, [userId]);
  await safeRun(`DELETE FROM salon_message_reads WHERE user_id = ?`, [userId]);
  await safeRun(`DELETE FROM poll_votes WHERE user_id = ?`, [userId]);
  await safeRun(`DELETE FROM salon_threads WHERE sender_id = ?`, [userId]);
  await safeRun(`DELETE FROM direct_user_pins WHERE user_id = ? OR contact_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM direct_payments WHERE user1_id = ? OR user2_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM direct_deadlines WHERE user1_id = ? OR user2_id = ?`, [userId, userId]);
  await safeRun(`DELETE FROM direct_contracts WHERE user1_id = ? OR user2_id = ?`, [userId, userId]);
  await safeRun(`UPDATE salon_tasks SET assigned_to = NULL WHERE assigned_to = ?`, [userId]);

  await run(`DELETE FROM users WHERE id = ?`, [userId]);

  return { success: true, userId, filesToUnlink: Array.from(filesSet) };
}

// Salon 6 Modules Helpers
async function getSalonTasks(salonId) {
  return await all(`SELECT t.*, u.display_name as assigned_name FROM salon_tasks t LEFT JOIN users u ON t.assigned_to = u.id WHERE t.salon_id = ? ORDER BY t.created_at DESC`, [salonId]);
}
async function createSalonTask({ id, salonId, title, description, assignedTo, dueDate, createdBy }) {
  return await run(
    `INSERT INTO salon_tasks (id, salon_id, title, description, assigned_to, due_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, salonId, title, description, assignedTo, dueDate, createdBy]
  );
}
async function updateSalonTaskStatus(taskId, status) {
  return await run(`UPDATE salon_tasks SET status = ? WHERE id = ?`, [status, taskId]);
}

async function deleteSalonTask(taskId) {
  return await run(`DELETE FROM salon_tasks WHERE id = ?`, [taskId]);
}

async function getTasksDueForReminder(todayDateStr) {
  return await all(
    `SELECT t.*, u.display_name as assigned_name, u.username as assigned_username, s.name as salon_name 
     FROM salon_tasks t 
     LEFT JOIN users u ON t.assigned_to = u.id 
     LEFT JOIN salons s ON t.salon_id = s.id 
     WHERE t.status != 'done' 
       AND t.due_date IS NOT NULL 
       AND DATE(t.due_date) <= ? 
       AND (t.last_reminder_date IS NULL OR t.last_reminder_date != ?)`,
    [todayDateStr, todayDateStr]
  );
}
async function updateTaskReminderDate(taskId, todayDateStr) {
  return await run(`UPDATE salon_tasks SET last_reminder_date = ? WHERE id = ?`, [todayDateStr, taskId]);
}

async function getThreadMessages(parentMessageId) {
  const rows = await all(`SELECT * FROM salon_threads WHERE parent_message_id = ? ORDER BY created_at ASC`, [parentMessageId]);
  return (rows || []).map(r => ({
    ...r,
    content: decryptMessageContent(r.content)
  }));
}
async function addThreadMessage({ id, parentMessageId, salonId, senderId, senderName, content }) {
  const encContent = encryptMessageContent(content);
  return await run(
    `INSERT INTO salon_threads (id, parent_message_id, salon_id, sender_id, sender_name, content) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, parentMessageId, salonId, senderId, senderName, encContent]
  );
}
async function getThreadCounts(salonId) {
  return await all(`SELECT parent_message_id, COUNT(*) as count FROM salon_threads WHERE salon_id = ? GROUP BY parent_message_id`, [salonId]);
}

async function getSalonDecisions(salonId) {
  const decisions = await all(`SELECT * FROM salon_decisions WHERE salon_id = ? ORDER BY created_at DESC`, [salonId]);
  const allUsers = await all(`SELECT id, display_name, username FROM users`);
  const userMap = {};
  allUsers.forEach(u => { userMap[u.id] = u.display_name || u.username; });

  return decisions.map(d => {
    let responsibleName = 'Toute l\'équipe';
    if (d.responsible_id) {
      const ids = d.responsible_id.split(',').map(s => s.trim()).filter(Boolean);
      if (ids.length > 0) {
        const names = ids.map(id => userMap[id] || id);
        responsibleName = names.join(', ');
      }
    }
    return {
      ...d,
      responsible_name: responsibleName
    };
  });
}
async function createSalonDecision({ id, salonId, title, description, sourceMessageId, responsibleId, decidedBy }) {
  return await run(
    `INSERT INTO salon_decisions (id, salon_id, title, description, source_message_id, responsible_id, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, salonId, title, description, sourceMessageId, responsibleId, decidedBy]
  );
}
async function deleteSalonDecision(decisionId) {
  return await run(`DELETE FROM salon_decisions WHERE id = ?`, [decisionId]);
}

async function getSalonFinances(salonId) {
  let finance = await get(`SELECT * FROM salon_finances WHERE salon_id = ?`, [salonId]);
  if (!finance) {
    await run(`INSERT OR IGNORE INTO salon_finances (salon_id, target_amount, currency) VALUES (?, 0, 'FCFA')`, [salonId]);
    finance = { salon_id: salonId, target_amount: 0, currency: 'FCFA' };
  }
  const transactions = await all(`SELECT * FROM salon_finance_transactions WHERE salon_id = ? ORDER BY created_at DESC`, [salonId]);
  const stats = await get(`
    SELECT 
      SUM(CASE WHEN type = 'contribution' THEN amount ELSE 0 END) as total_contributions,
      SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) as total_expenses
    FROM salon_finance_transactions WHERE salon_id = ?
  `, [salonId]);

  return {
    target_amount: finance.target_amount || 0,
    currency: finance.currency || 'FCFA',
    total_contributions: (stats && stats.total_contributions) || 0,
    total_expenses: (stats && stats.total_expenses) || 0,
    balance: ((stats && stats.total_contributions) || 0) - ((stats && stats.total_expenses) || 0),
    transactions: transactions || []
  };
}
async function setSalonFinanceTarget(salonId, targetAmount, currency = 'FCFA') {
  return await run(
    `INSERT INTO salon_finances (salon_id, target_amount, currency) VALUES (?, ?, ?) ON CONFLICT(salon_id) DO UPDATE SET target_amount = ?, currency = ?, updated_at = CURRENT_TIMESTAMP`,
    [salonId, targetAmount, currency, targetAmount, currency]
  );
}
async function addSalonTransaction({ id, salonId, type, memberId, memberName, amount, category, receiptUrl, note, createdBy }) {
  return await run(
    `INSERT INTO salon_finance_transactions (id, salon_id, type, member_id, member_name, amount, category, receipt_url, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, salonId, type, memberId, memberName, amount, category, receiptUrl, note, createdBy]
  );
}
async function deleteSalonTransaction(transactionId) {
  return await run(`DELETE FROM salon_finance_transactions WHERE id = ?`, [transactionId]);
}
async function setSalonBroadcastOnly(salonId, broadcastOnly) {
  return await run(`UPDATE salons SET broadcast_only = ? WHERE id = ?`, [broadcastOnly ? 1 : 0, salonId]);
}

// ==================== DIRECT 1-ON-1 MODULES HELPERS ====================

// 1. Direct Contracts
async function getDirectContracts(user1Id, user2Id) {
  return await all(
    `SELECT * FROM direct_contracts 
     WHERE (user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)
     ORDER BY created_at DESC`,
    [user1Id, user2Id, user2Id, user1Id]
  );
}

async function getDirectContractById(id) {
  return await get(`SELECT * FROM direct_contracts WHERE id = ?`, [id]);
}

async function createDirectContract({ id, user1Id, user2Id, title, description, amount, currency = 'FCFA', deadline, createdBy }) {
  return await run(
    `INSERT INTO direct_contracts (id, user1_id, user2_id, title, description, amount, currency, deadline, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [id, user1Id, user2Id, title, description || '', amount || 0, currency, deadline || null, createdBy]
  );
}

async function updateDirectContractStatus(id, status, acceptedBy = null) {
  if (status === 'accepted') {
    return await run(
      `UPDATE direct_contracts SET status = ?, accepted_by = ?, accepted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [status, acceptedBy, id]
    );
  }
  return await run(
    `UPDATE direct_contracts SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [status, id]
  );
}

async function deleteDirectContract(id, userId) {
  return await run(
    `DELETE FROM direct_contracts WHERE id = ? AND (user1_id = ? OR user2_id = ? OR created_by = ?)`,
    [id, userId, userId, userId]
  );
}

// 2. Direct Deadlines
async function getDirectDeadlines(user1Id, user2Id) {
  return await all(
    `SELECT * FROM direct_deadlines 
     WHERE (user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)
     ORDER BY due_date ASC`,
    [user1Id, user2Id, user2Id, user1Id]
  );
}

async function createDirectDeadline({ id, user1Id, user2Id, title, description, dueDate, type = 'deadline', createdBy }) {
  return await run(
    `INSERT INTO direct_deadlines (id, user1_id, user2_id, title, description, due_date, type, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [id, user1Id, user2Id, title, description || '', dueDate, type, createdBy]
  );
}

async function toggleDirectDeadlineStatus(id) {
  const item = await get(`SELECT status FROM direct_deadlines WHERE id = ?`, [id]);
  if (!item) return null;
  const newStatus = item.status === 'completed' ? 'pending' : 'completed';
  await run(`UPDATE direct_deadlines SET status = ? WHERE id = ?`, [newStatus, id]);
  return newStatus;
}

async function deleteDirectDeadline(id) {
  return await run(`DELETE FROM direct_deadlines WHERE id = ?`, [id]);
}

async function getDirectDeadlinesDueForReminder() {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  return await all(
    `SELECT * FROM direct_deadlines
     WHERE status != 'completed'
       AND CAST(due_date AS text) LIKE ?
       AND (last_reminder_date IS NULL OR last_reminder_date != ?)`,
    [`${todayStr}%`, todayStr]
  );
}

async function updateDirectDeadlineReminderDate(id, dateStr) {
  return await run(`UPDATE direct_deadlines SET last_reminder_date = ? WHERE id = ?`, [dateStr, id]);
}

// 3. Direct User Pins (Encrypted at rest with AES-256-GCM)
async function getUserDirectPins(userId, contactId) {
  const rows = await all(
    `SELECT * FROM direct_user_pins WHERE user_id = ? AND contact_id = ? ORDER BY created_at DESC`,
    [userId, contactId]
  );
  return rows.map(r => ({
    ...r,
    title: decryptMessageContent(r.title),
    content: decryptMessageContent(r.content)
  }));
}

async function createUserDirectPin({ id, userId, contactId, title, content, category = 'note' }) {
  const encryptedTitle = encryptMessageContent(title);
  const encryptedContent = encryptMessageContent(content);
  return await run(
    `INSERT INTO direct_user_pins (id, user_id, contact_id, title, content, category) VALUES (?, ?, ?, ?, ?, ?)`,
    [id, userId, contactId, encryptedTitle, encryptedContent, category]
  );
}

async function deleteUserDirectPin(id, userId) {
  return await run(`DELETE FROM direct_user_pins WHERE id = ? AND user_id = ?`, [id, userId]);
}

// 4. Direct Payments
async function getDirectPayments(user1Id, user2Id) {
  return await all(
    `SELECT * FROM direct_payments 
     WHERE (user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)
     ORDER BY created_at DESC`,
    [user1Id, user2Id, user2Id, user1Id]
  );
}

async function createDirectPayment({ id, user1Id, user2Id, contractId, amount, currency = 'FCFA', paymentMethod = 'Mobile Money', reference, receiptUrl, note, paidBy }) {
  return await run(
    `INSERT INTO direct_payments (id, user1_id, user2_id, contract_id, amount, currency, payment_method, reference, receipt_url, note, paid_by, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'declared')`,
    [id, user1Id, user2Id, contractId || null, amount, currency, paymentMethod, reference || '', receiptUrl || null, note || '', paidBy]
  );
}

async function confirmDirectPayment(id, confirmedBy) {
  return await run(
    `UPDATE direct_payments SET status = 'confirmed', confirmed_by = ?, confirmed_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [confirmedBy, id]
  );
}

// 5. Direct Files (Aggregated media & documents from messages, excluding stickers)
async function getDirectFiles(user1Id, user2Id) {
  const msgs = await all(
    `SELECT id, sender_id, sender_name, receiver_id, content, timestamp
     FROM messages
     WHERE (
       (sender_id = ? AND receiver_id = ?) OR 
       (sender_id = ? AND receiver_id = ?)
     )
     AND (channel_type = 'private' OR channel_type = 'direct')
     AND (deleted_scope IS NULL OR deleted_scope != 'all')
     ORDER BY timestamp DESC`,
    [user1Id, user2Id, user2Id, user1Id]
  );

  const files = [];
  for (const m of msgs) {
    let parsed = null;
    if (typeof m.content === 'object' && m.content !== null) {
      parsed = m.content;
    } else if (typeof m.content === 'string') {
      try {
        parsed = JSON.parse(m.content);
      } catch (e) { }
    }

    if (parsed && (parsed.url || parsed.fileUrl)) {
      const url = parsed.url || parsed.fileUrl;
      if (parsed.type === 'sticker' || String(url).includes('/img/stickers/')) continue;

      const fileName = parsed.fileName || parsed.name || (typeof url === 'string' ? url.split('/').pop() : 'Fichier');
      let mediaType = parsed.type || 'file';
      const mime = String(parsed.fileType || parsed.mimeType || '').toLowerCase();

      if (typeof url === 'string') {
        if (mediaType === 'audio' || mediaType === 'voice' || mime.startsWith('audio/') || url.includes('_voice_') || url.match(/\.(mp3|wav|ogg|m4a|weba|aac)$/i)) mediaType = 'audio';
        else if (mime.startsWith('image/') || url.match(/\.(jpg|jpeg|png|webp|gif|svg)$/i)) mediaType = 'image';
        else if (mime.startsWith('video/') || url.match(/\.(mp4|webm|mov|mkv)$/i)) mediaType = 'video';
        else mediaType = 'file';
      }

      files.push({
        id: m.id,
        sender_id: m.sender_id,
        sender_name: m.sender_name,
        text: fileName,
        file_name: fileName,
        media_url: url,
        file_url: url,
        file_size: parsed.fileSize || parsed.size || null,
        file_type: parsed.fileType || mediaType,
        media_type: mediaType,
        timestamp: m.timestamp,
        created_at: m.timestamp
      });
    }
  }
  return files;
}

async function clearDirectMessages(userId, contactId) {
  return await run(
    `UPDATE messages 
     SET deleted_scope = 'all', deleted_by = ?, deleted_at = CURRENT_TIMESTAMP 
     WHERE channel_type IN ('direct', 'private') 
     AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))`,
    [userId, userId, contactId, contactId, userId]
  );
}

async function createInviteToken(userId, ttlHours = 48) {
  const token = crypto.randomBytes(8).toString('hex');
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
  await run(
    `INSERT INTO invite_tokens (token, user_id, expires_at) VALUES (?, ?, ?)`,
    [token, String(userId), expiresAt]
  );
  // Opportunistic cleanup of expired tokens older than 7 days
  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  run(`DELETE FROM invite_tokens WHERE expires_at < ?`, [cutoff]).catch(() => { });
  return { token, expiresAt };
}

async function getInviteToken(token) {
  if (!token) return null;
  return await get(`SELECT * FROM invite_tokens WHERE token = ?`, [String(token).trim()]);
}

async function consumeInviteToken(token, usedByUserId) {
  if (!token) return false;
  const nowIso = new Date().toISOString();
  const res = await run(
    `UPDATE invite_tokens SET used_by = ?, used_at = ? WHERE token = ? AND used_at IS NULL AND expires_at > ?`,
    [String(usedByUserId), nowIso, String(token).trim(), nowIso]
  );
  return Boolean(res && res.changes > 0);
}

module.exports = {
  createInviteToken,
  getInviteToken,
  consumeInviteToken,
  db,
  pgPool,
  get,
  all,
  run,
  getUserCount,
  createUser,
  getUserByUsername,
  getUserById,
  getAllUsers,
  updateUser,
  deleteUser,
  getContactsForUser,
  addContact,
  removeContact,
  searchUsers,
  getUnreadCountsForUser,
  markMessagesAsRead,
  saveSubscription,
  deduplicateUserPushSubscriptions,
  getSubscriptionsByUserId,
  getAdminSubscriptions,
  getAllPushSubscriptions,
  deleteSubscriptionByEndpoint,
  createSystemAnnouncement,
  getLatestSystemAnnouncement,
  getActiveSystemAnnouncements,
  deactivateAllSystemAnnouncements,
  saveMessage,
  getMessages,
  getDirectMessages,
  clearDirectMessages,
  getMessageById,
  softDeleteMessage,
  hardDeleteMessage,
  editMessage,
  toggleMessageReaction,
  getSupportConversations,
  markSupportMessagesAsRead,
  clearSupportMessages,
  // Salons exports
  createSalon,
  getSalonsForUser,
  getSalonById,
  updateSalonAvatar,
  getSalonMembers,
  isSalonAdmin,
  isSalonCreator,
  updateSalonMemberRole,
  addSalonMember,
  removeSalonMember,
  // Meetings exports
  scheduleSalonMeeting,
  startScheduledSalonMeeting,
  endSalonMeeting,
  checkUpcomingScheduledMeetings,
  blockSalonMember,
  isSalonMemberBlocked,
  updateSalonInfo,
  deleteSalon,
  markSalonMessagesAsRead,
  markSalonMessageReadByMembers,
  getSalonMessages,
  // Collaborative Salon Exports
  createPoll,
  getPollById,
  votePoll,
  setSalonPinnedMessage,
  setUniversalPinnedMessage,
  getUniversalPinnedMessages,
  getSalonMediaFiles,
  // Salon 6 Modules Exports
  getSalonTasks,
  createSalonTask,
  updateSalonTaskStatus,
  deleteSalonTask,
  getTasksDueForReminder,
  updateTaskReminderDate,
  getThreadMessages,
  addThreadMessage,
  getThreadCounts,
  getSalonDecisions,
  createSalonDecision,
  deleteSalonDecision,
  getSalonFinances,
  setSalonFinanceTarget,
  addSalonTransaction,
  deleteSalonTransaction,
  setSalonBroadcastOnly,
  getSalonMessageReaders,
  // Direct 1-on-1 Modules Exports
  getDirectContracts,
  getDirectContractById,
  createDirectContract,
  updateDirectContractStatus,
  deleteDirectContract,
  getDirectDeadlines,
  createDirectDeadline,
  toggleDirectDeadlineStatus,
  deleteDirectDeadline,
  getDirectDeadlinesDueForReminder,
  updateDirectDeadlineReminderDate,
  getUserDirectPins,
  createUserDirectPin,
  deleteUserDirectPin,
  getDirectPayments,
  createDirectPayment,
  confirmDirectPayment,
  getDirectFiles,
  // Contact Requests exports
  areUsersContacts,
  getUserByExactUsername,
  createContactRequest,
  getPendingContactRequests,
  getContactRequestById,
  acceptContactRequest,
  rejectContactRequest,
  // SuperAdmin exports
  banUser,
  getAllUsersForAdmin,
  getAdminMetrics,
  nukeUser,
  // Password Recovery exports
  setUserRecoveryPin,
  setUserBackupKey,
  // Targeted Chat Lock exports
  getUserChatLockPinHash,
  setUserChatLockPinHash,
  getLockedChatsForUser,
  isChatLockedForUser,
  lockChatForUser,
  unlockChatForUser,
  getUserContactsCount,
  createApprovedTrustedResetCode,
  updateUserPassword,
  createPasswordResetRequest,
  getPendingResetRequests,
  approveResetRequest,
  getApprovedResetRequestByUsername,
  markResetRequestUsed,
  // Push Privacy exports
  getUserPushPrivacy,
  setUserPushPrivacy,
  searchInChatMessages,
  getMessageContext,
  updateUserAvatar,
  getAllActiveAvatarUrls,
  encryptMessageContent,
  decryptMessageContent,
  updateUserProfile,
  updateUserLastActive,
  // Reviews / Témoignages
  createReview,
  getApprovedReviews,
  getReviewsStats,
  initTables
};

// Reviews Functions Implementations
async function createReview({ name, role, rating, comment, ip_address, is_approved = 1 }) {
  const cleanName = (name || '').trim().substring(0, 80);
  const cleanRole = (role || '').trim().substring(0, 80);
  const cleanComment = (comment || '').trim().substring(0, 1000);
  const cleanRating = Math.max(1, Math.min(5, parseInt(rating, 10) || 5));

  const result = await run(
    `INSERT INTO reviews (name, role, rating, comment, is_approved, ip_address) VALUES (?, ?, ?, ?, ?, ?)`,
    [cleanName, cleanRole, cleanRating, cleanComment, is_approved ? 1 : 0, ip_address || null]
  );
  return { id: result.id, name: cleanName, role: cleanRole, rating: cleanRating, comment: cleanComment };
}

async function getApprovedReviews(limit = 20) {
  const rows = await all(
    `SELECT id, name, role, rating, comment, created_at FROM reviews WHERE is_approved = 1 ORDER BY created_at DESC LIMIT ?`,
    [parseInt(limit, 10) || 20]
  );
  return rows || [];
}

async function getReviewsStats() {
  const row = await get(
    `SELECT COUNT(*) as count, AVG(rating) as avg_rating FROM reviews WHERE is_approved = 1`
  );
  return {
    count: row ? (row.count || 0) : 0,
    average: row && row.avg_rating ? parseFloat(row.avg_rating.toFixed(1)) : 5.0
  };
}

// ==========================================
// Scheduled & Live Meetings for Salons
// ==========================================

async function scheduleSalonMeeting(salonId, meetingData, senderId, senderName, msgId = null) {
  const finalMsgId = msgId || `msg_${crypto.randomBytes(16).toString('hex')}`;
  const timestamp = new Date().toISOString();
  await saveMessage({
    id: finalMsgId,
    channelType: 'salon',
    senderId: senderId,
    senderName: senderName,
    receiverId: salonId,
    content: JSON.stringify(meetingData),
    timestamp: timestamp
  });

  return {
    id: finalMsgId,
    senderId: senderId,
    sender_id: senderId,
    senderName: senderName,
    sender_name: senderName,
    receiverId: salonId,
    receiver_id: salonId,
    channelType: 'salon',
    channel_type: 'salon',
    content: JSON.stringify(meetingData),
    timestamp: timestamp
  };
}

async function startScheduledSalonMeeting(salonId, messageId, requestedUserId) {
  const m = await get(`SELECT * FROM messages WHERE id = ? AND receiver_id = ? AND channel_type = 'salon'`, [messageId, salonId]);
  if (!m) return { error: 'Réunion programmée introuvable' };

  let plainContent = m.content;
  try {
    plainContent = decryptMessageContent(m.content);
  } catch (e) { }

  let data;
  try {
    data = JSON.parse(plainContent);
  } catch (e) {
    return { error: 'Données de réunion invalides' };
  }

  if (!data || (data.type !== 'scheduled_meeting' && data.type !== 'meeting')) {
    return { error: 'Ce message n\'est pas une réunion' };
  }

  // Seul l'hôte qui a programmé la réunion (ou le propriétaire du salon) a le droit de la démarrer
  const isMeetingStarter = (data.startedById && String(data.startedById) === String(requestedUserId)) || (m.sender_id && String(m.sender_id) === String(requestedUserId));
  const salon = await getSalonById(salonId);
  const isSalonOwner = salon && String(salon.creator_id || salon.creatorId) === String(requestedUserId);

  if (!isMeetingStarter && !isSalonOwner) {
    return { error: 'Seul l\'hôte qui a programmé la réunion peut la démarrer.' };
  }

  data.status = 'live';
  data.startedAt = new Date().toISOString();
  data.text = `[Réunion] ${data.title || 'Réunion'} est maintenant EN DIRECT !`;

  const encContent = encryptMessageContent(JSON.stringify(data));
  await run(`UPDATE messages SET content = ? WHERE id = ?`, [encContent, messageId]);

  return { messageId: m.id, updatedData: data, salonName: salon ? salon.name : 'Salon' };
}

async function endSalonMeeting(salonId, endedBy, requestedUserId = null) {
  const msgs = await all(
    `SELECT * FROM messages WHERE channel_type = 'salon' AND receiver_id = ? ORDER BY timestamp DESC LIMIT 30`,
    [salonId]
  );
  for (const m of msgs) {
    let plainContent = m.content;
    try {
      plainContent = decryptMessageContent(m.content);
    } catch (e) { }
    try {
      const data = JSON.parse(plainContent);
      if (data && (data.type === 'meeting' || data.type === 'scheduled_meeting') && data.status !== 'ended') {
        if (requestedUserId) {
          const isMeetingStarter = (data.startedById && String(data.startedById) === String(requestedUserId)) || (m.sender_id && String(m.sender_id) === String(requestedUserId));
          const salon = await getSalonById(salonId);
          const isSalonOwner = salon && String(salon.creator_id || salon.creatorId) === String(requestedUserId);
          if (!isMeetingStarter && !isSalonOwner) {
            return { error: 'Permission refusée : seul l\'hôte peut mettre fin à la réunion pour tout le monde.' };
          }
        }

        data.status = 'ended';
        data.endedBy = endedBy;
        data.endedAt = new Date().toISOString();
        data.text = `[Réunion] Réunion terminée par ${endedBy}.`;
        const encContent = encryptMessageContent(JSON.stringify(data));
        await run(`UPDATE messages SET content = ? WHERE id = ?`, [encContent, m.id]);
        return { messageId: m.id, updatedData: data };
      }
    } catch (e) { }
  }
  return null;
}

async function checkUpcomingScheduledMeetings() {
  const msgs = await all(
    `SELECT * FROM messages WHERE channel_type = 'salon' ORDER BY timestamp DESC LIMIT 60`
  );
  const reminders = [];
  const now = Date.now();

  for (const m of msgs) {
    let plainContent = m.content;
    try {
      plainContent = decryptMessageContent(m.content);
    } catch (e) { }

    try {
      const data = JSON.parse(plainContent);
      if (data && data.type === 'scheduled_meeting' && data.status === 'scheduled' && data.scheduledAt) {
        const scheduledTime = new Date(data.scheduledAt).getTime();
        const diffMs = scheduledTime - now;
        const diffMinutes = diffMs / 60000;

        // 1. Rappel 15 minutes avant (entre 2 et 16 minutes avant)
        if (!data.reminder15Sent && !data.reminderSent && diffMinutes <= 16 && diffMinutes > 2) {
          data.reminder15Sent = true;
          data.reminderSent = true;
          const encContent = encryptMessageContent(JSON.stringify(data));
          await run(`UPDATE messages SET content = ? WHERE id = ?`, [encContent, m.id]);

          reminders.push({
            type: '15min',
            messageId: m.id,
            salonId: m.receiver_id,
            meetingData: data
          });
        }
        // 2. Rappel à l'heure H (entre 2 min avant et 15 min après le début prévu)
        else if (!data.reminderNowSent && diffMinutes <= 2 && diffMinutes >= -15) {
          data.reminderNowSent = true;
          const encContent = encryptMessageContent(JSON.stringify(data));
          await run(`UPDATE messages SET content = ? WHERE id = ?`, [encContent, m.id]);

          reminders.push({
            type: 'now',
            messageId: m.id,
            salonId: m.receiver_id,
            meetingData: data
          });
        }
      }
    } catch (e) { }
  }

  return reminders;
}
