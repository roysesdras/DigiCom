/**
 * Automated Encrypted Database Backup Script for Digicom
 * 
 * Supports both PostgreSQL (primary enterprise mode) and SQLite (legacy fallback).
 * Performs an online snapshot/dump, encrypts it using AES-256-GCM,
 * and transfers the encrypted backup file via secure SSH/rsync to the dedicated
 * storage VPS (162.35.166.27) in /root/storage_digicom/backups/.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { sendTelegramAlert } = require('./telegram-notifier');

// Fallback to load .env if not loaded by parent process
if (!process.env.DATABASE_URL && !process.env.TELEGRAM_BOT_TOKEN) {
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

const dbPath = path.join(__dirname, 'data', 'digicom.db');
const backupDir = path.join(__dirname, 'data', 'backups');
const remoteHost = process.env.STORAGE_HOST || '162.35.166.27';
const remoteUser = process.env.STORAGE_USER || 'root';
const remoteBackupDir = process.env.STORAGE_BACKUP_PATH || '/root/storage_digicom/backups';
const sshKeyPath = process.env.STORAGE_SSH_KEY || '/root/.ssh/id_ed25519_digicom';
const secretKeyStr = process.env.BACKUP_ENCRYPTION_KEY || process.env.JWT_SECRET || (() => {
  const localKeyFile = path.join(__dirname, 'data', 'backup.key');
  if (fs.existsSync(localKeyFile)) return fs.readFileSync(localKeyFile, 'utf8').trim();
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(localKeyFile, generated, { mode: 0o600 });
  return generated;
})();

// Derive 32-byte key for AES-256 from secret
const encryptionKey = crypto.createHash('sha256').update(secretKeyStr).digest();

if (!fs.existsSync(backupDir)) {
  fs.mkdirSync(backupDir, { recursive: true });
}

function runRsync(args) {
  return new Promise((resolve, reject) => {
    execFile('rsync', args, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve(stdout.trim());
    });
  });
}

function ensurePgDumpAvailable() {
  return new Promise((resolve) => {
    execFile('which', ['pg_dump'], (err) => {
      if (!err) return resolve();
      console.warn('[*] pg_dump not found in PATH, installing postgresql-client automatically...');
      execFile('apk', ['add', '--no-cache', 'postgresql-client'], () => resolve());
    });
  });
}

async function createPostgresDump(targetPath) {
  await ensurePgDumpAvailable();
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(process.env.DATABASE_URL);
      const env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password) };
      execFile('pg_dump', [
        '-h', u.hostname,
        '-p', u.port || '5432',
        '-U', decodeURIComponent(u.username),
        '-d', u.pathname.replace(/^\//, ''),
        '-F', 'c',
        '-f', targetPath
      ], { env }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
          return reject(new Error('pg_dump resulted in missing or empty snapshot'));
        }
        resolve();
      });
    } catch (e) {
      reject(e);
    }
  });
}

const { db: activeDb } = require('./database');
const sqlite3 = require('sqlite3').verbose();

function createDatabaseSnapshot(sourcePath, targetPath) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(targetPath)) {
      try { fs.unlinkSync(targetPath); } catch (e) {}
    }
    const safePath = targetPath.replace(/'/g, "''");

    // 1. Try VACUUM INTO on active database connection
    if (activeDb && typeof activeDb.run === 'function') {
      activeDb.run(`VACUUM INTO '${safePath}'`, (err) => {
        if (!err && fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
          console.log('[+] Atomic activeDb VACUUM INTO completed successfully.');
          return resolve();
        }
        console.warn('[-] activeDb VACUUM INTO notice, trying fallback standalone instance:', err ? err.message : 'empty target');
        fallbackVacuum(sourcePath, targetPath).then(resolve).catch(reject);
      });
      return;
    }

    fallbackVacuum(sourcePath, targetPath).then(resolve).catch(reject);
  });
}

function fallbackVacuum(sourcePath, targetPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(sourcePath, sqlite3.OPEN_READONLY, (err) => {
      if (err) return reject(err);
      const safePath = targetPath.replace(/'/g, "''");
      db.run(`VACUUM INTO '${safePath}'`, (vacuumErr) => {
        db.close(() => {
          if (vacuumErr) return reject(vacuumErr);
          if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
            return reject(new Error('VACUUM INTO resulted in missing or empty snapshot'));
          }
          resolve();
        });
      });
    });
  });
}

async function performBackup() {
  const startTime = Date.now();
  console.log('[+] Starting automated encrypted database backup...');
  
  const isPostgres = !!process.env.DATABASE_URL;
  if (!isPostgres && !fs.existsSync(dbPath)) {
    console.error('[-] Error: Neither DATABASE_URL configured nor SQLite file found at', dbPath);
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tempSnapshot = path.join(backupDir, `snapshot_${timestamp}.${isPostgres ? 'pgdump' : 'db'}`);
  const encryptedBackup = path.join(backupDir, `digicom_backup_${timestamp}.db.enc`);

  try {
    // 1. Create database snapshot
    if (isPostgres) {
      console.log('[*] Dumping active PostgreSQL database...');
      await createPostgresDump(tempSnapshot);
      console.log('[+] PostgreSQL dump completed successfully:', tempSnapshot);
    } else {
      console.log('[*] Creating atomic SQLite snapshot...');
      try {
        await createDatabaseSnapshot(dbPath, tempSnapshot);
        console.log('[+] Non-blocking SQLite snapshot created:', tempSnapshot);
      } catch (vErr) {
        console.warn('[-] VACUUM INTO failed, falling back to direct copyFileSync:', vErr.message);
        fs.copyFileSync(dbPath, tempSnapshot);
      }
    }

    // Validation: Verify that the snapshot actually contains data
    const snapshotStat = fs.existsSync(tempSnapshot) ? fs.statSync(tempSnapshot) : null;
    if (!snapshotStat || snapshotStat.size < 1000) {
      throw new Error(`Invalid snapshot file size (${snapshotStat ? snapshotStat.size : 0} bytes). Backup aborted.`);
    }
    console.log(`[+] Snapshot verified: ${Math.round(snapshotStat.size / 1024)} KB.`);

    // 2. Encrypt database snapshot using AES-256-GCM
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
    
    const input = fs.readFileSync(tempSnapshot);
    const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Pack IV (16B) + AuthTag (16B) + Encrypted Payload
    const finalBuffer = Buffer.concat([iv, authTag, encrypted]);
    fs.writeFileSync(encryptedBackup, finalBuffer);
    console.log(`[+] Backup encrypted with AES-256-GCM: ${encryptedBackup} (${Math.round(finalBuffer.length / 1024)} KB)`);

    // 3. Transfer encrypted backup file to remote storage VPS
    console.log('[+] Transferring backup to remote storage VPS...');
    await runRsync([
      '-avz',
      '-e', `ssh -i ${sshKeyPath} -o StrictHostKeyChecking=no`,
      encryptedBackup,
      `${remoteUser}@${remoteHost}:${remoteBackupDir}/`
    ]);
    console.log('[+] Backup successfully transferred to remote storage VPS:', `${remoteHost}:${remoteBackupDir}/`);

    // 4. Remote Retention Management (Purge backups older than 14 days and clean zero-byte files)
    try {
      console.log('[+] Enforcing 14-day remote retention policy...');
      await new Promise((resolve) => {
        execFile('ssh', [
          '-i', sshKeyPath,
          '-o', 'StrictHostKeyChecking=no',
          `${remoteUser}@${remoteHost}`,
          `find ${remoteBackupDir} -type f -size 32c -delete; find ${remoteBackupDir} -type f -name "digicom_backup_*.db.enc" -mtime +14 -delete`
        ], (err) => {
          if (err) console.warn('[-] Remote retention notice:', err.message);
          else console.log('[+] Remote retention enforced successfully (older backups and empty files cleaned).');
          resolve();
        });
      });
    } catch (retentionErr) {
      console.warn('[-] Remote retention exception:', retentionErr.message);
    }

    // 5. Cleanup local temporary backup files
    if (fs.existsSync(tempSnapshot)) fs.unlinkSync(tempSnapshot);
    if (fs.existsSync(encryptedBackup)) fs.unlinkSync(encryptedBackup);
    console.log('[+] Local temporary backup files cleaned up.');

    // 6. Send Telegram confirmation alert
    try {
      const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
      const backupFileName = path.basename(encryptedBackup);
      const fileSizeKB = Math.round(snapshotStat.size / 1024);
      const fileSizeMB = (snapshotStat.size / (1024 * 1024)).toFixed(2);
      const nowStr = new Date().toLocaleString('fr-FR', {
        timeZone: 'Africa/Porto-Novo',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });

      const alertMsg = [
        '🛡️ <b>[DigiCom] Sauvegarde Nocturne Réussie</b>',
        '',
        '✅ <b>Statut :</b> Succès opérationnel',
        `⏱️ <b>Date & Heure :</b> ${nowStr}`,
        `📦 <b>Base :</b> ${isPostgres ? 'PostgreSQL (<code>digicom_postgres</code>)' : 'SQLite (<code>digicom.db</code>)'}`,
        '🔒 <b>Chiffrement :</b> AES-256-GCM',
        `📊 <b>Taille Snapshot :</b> ${fileSizeMB} Mo (${fileSizeKB} Ko)`,
        `📁 <b>Fichier distant :</b> <code>${backupFileName}</code>`,
        `🌐 <b>Stockage Off-Site :</b> <code>${remoteHost}:${remoteBackupDir}/</code>`,
        '⏳ <b>Rétention :</b> 14 jours glissants (anciens purgés)',
        `⚡ <b>Durée du processus :</b> ${durationSec}s`
      ].join('\n');

      await sendTelegramAlert(alertMsg);
    } catch (telegramErr) {
      console.warn('[-] Telegram notification notice:', telegramErr.message);
    }

  } catch (err) {
    console.error('[-] Backup process failed:', err.message);
    if (fs.existsSync(tempSnapshot)) fs.unlinkSync(tempSnapshot);
    if (fs.existsSync(encryptedBackup)) fs.unlinkSync(encryptedBackup);

    try {
      const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
      const nowStr = new Date().toLocaleString('fr-FR', {
        timeZone: 'Africa/Porto-Novo',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });

      const alertFail = [
        '🚨 <b>[DigiCom] ÉCHEC DE LA SAUVEGARDE</b>',
        '',
        '❌ <b>Statut :</b> Échec critique',
        `⏱️ <b>Date & Heure :</b> ${nowStr}`,
        `⚠️ <b>Erreur :</b> <code>${err.message}</code>`,
        `⚡ <b>Durée avant échec :</b> ${durationSec}s`,
        `🔍 <b>Action requise :</b> Vérifier l'espace disque ou la connectivité SSH vers ${remoteHost}.`
      ].join('\n');

      await sendTelegramAlert(alertFail);
    } catch (telegramErr) {
      console.warn('[-] Telegram notification notice:', telegramErr.message);
    }
  }
}

if (require.main === module) {
  performBackup().then(() => {
    process.exit(0);
  }).catch((err) => {
    console.error('[-] Fatal backup error:', err);
    process.exit(1);
  });
}

module.exports = { performBackup };
