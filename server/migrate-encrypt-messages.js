const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// 1. Load environment variables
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

const rawKey = process.env.MESSAGE_ENCRYPTION_KEY || process.env.JWT_SECRET || 'digicom_fallback_message_secret_salt_2026';
const MESSAGE_ENCRYPTION_KEY = crypto.createHash('sha256').update(String(rawKey)).digest();

function encryptMessageContent(plainText) {
  if (plainText === null || plainText === undefined) return plainText;
  const textStr = typeof plainText === 'string' ? plainText : JSON.stringify(plainText);
  if (textStr.startsWith('enc:v1:')) return textStr;

  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', MESSAGE_ENCRYPTION_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(textStr, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `enc:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  } catch (err) {
    console.error('[-] Encryption error:', err.message);
    return textStr;
  }
}

function decryptMessageContent(cipherText) {
  if (!cipherText || typeof cipherText !== 'string' || !cipherText.startsWith('enc:v1:')) {
    return cipherText;
  }
  try {
    const parts = cipherText.split(':');
    if (parts.length !== 5) return cipherText;
    const iv = Buffer.from(parts[2], 'hex');
    const authTag = Buffer.from(parts[3], 'hex');
    const encrypted = Buffer.from(parts[4], 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', MESSAGE_ENCRYPTION_KEY, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    console.error('[-] Failed to decrypt:', err.message);
    return cipherText;
  }
}

const dbPath = path.join(__dirname, 'data', 'digicom.db');
console.log(`[*] Connexion à la base: ${dbPath}`);
const db = new sqlite3.Database(dbPath, async (err) => {
  if (err) {
    console.error('[-] Impossible d\'ouvrir la base de données:', err);
    process.exit(1);
  }

  try {
    // Check initial counts
    const counts = await new Promise((resolve, reject) => {
      db.get(
        `SELECT COUNT(*) as total, COUNT(CASE WHEN content LIKE 'enc:v1:%' THEN 1 END) as encrypted FROM messages`,
        (err, row) => err ? reject(err) : resolve(row)
      );
    });

    console.log(`[*] Messages trouvés: ${counts.total} au total (${counts.encrypted} déjà chiffrés, ${counts.total - counts.encrypted} à chiffrer)`);

    // Fetch unencrypted messages
    const unencrypted = await new Promise((resolve, reject) => {
      db.all(`SELECT id, content FROM messages WHERE content NOT LIKE 'enc:v1:%'`, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });

    if (unencrypted.length > 0) {
      console.log(`[*] Début du chiffrement de ${unencrypted.length} messages en lots atomiques...`);
      
      const BATCH_SIZE = 500;
      let migrated = 0;

      for (let i = 0; i < unencrypted.length; i += BATCH_SIZE) {
        const batch = unencrypted.slice(i, i + BATCH_SIZE);
        await new Promise((resolve, reject) => {
          db.serialize(() => {
            db.run('BEGIN TRANSACTION');
            const stmt = db.prepare('UPDATE messages SET content = ? WHERE id = ?');
            for (const msg of batch) {
              const enc = encryptMessageContent(msg.content);
              stmt.run(enc, msg.id);
            }
            stmt.finalize();
            db.run('COMMIT', (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
        });
        migrated += batch.length;
        process.stdout.write(`\r[+] Progression: ${migrated}/${unencrypted.length} (${Math.round((migrated / unencrypted.length) * 100)}%)`);
      }
      console.log('\n[+] Tous les messages de messages ont été chiffrés avec succès !');
    }

    // Check salon_threads
    const unencryptedThreads = await new Promise((resolve, reject) => {
      db.all(`SELECT id, content FROM salon_threads WHERE content NOT LIKE 'enc:v1:%'`, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });

    if (unencryptedThreads.length > 0) {
      console.log(`[*] Chiffrement de ${unencryptedThreads.length} messages de fils de salon...`);
      await new Promise((resolve, reject) => {
        db.serialize(() => {
          db.run('BEGIN TRANSACTION');
          const stmt = db.prepare('UPDATE salon_threads SET content = ? WHERE id = ?');
          for (const msg of unencryptedThreads) {
            stmt.run(encryptMessageContent(msg.content), msg.id);
          }
          stmt.finalize();
          db.run('COMMIT', (err) => err ? reject(err) : resolve());
        });
      });
      console.log('[+] Fils de salon chiffrés avec succès !');
    }

    // Final verification
    const finalCounts = await new Promise((resolve, reject) => {
      db.get(
        `SELECT COUNT(*) as total, COUNT(CASE WHEN content LIKE 'enc:v1:%' THEN 1 END) as encrypted FROM messages`,
        (err, row) => err ? reject(err) : resolve(row)
      );
    });
    console.log(`[+] Statut final: ${finalCounts.encrypted}/${finalCounts.total} messages chiffrés.`);

    // Quick verification sample
    const sample = await new Promise((resolve, reject) => {
      db.get(`SELECT id, content FROM messages LIMIT 1`, (err, row) => err ? reject(err) : resolve(row));
    });
    if (sample) {
      console.log(`[+] Exemple message id=${sample.id}`);
      console.log(`    Stocké brut: ${sample.content.substring(0, 50)}...`);
      const decrypted = decryptMessageContent(sample.content);
      console.log(`    Déchiffré: ${decrypted.substring(0, 60)}...`);
    }

    db.close(() => {
      console.log('[+] Migration terminée.');
      process.exit(0);
    });
  } catch (error) {
    console.error('[-] Erreur durant la migration:', error);
    db.close(() => process.exit(1));
  }
});
