require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const { Server } = require('socket.io');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { randomUUID } = require('crypto');
const uuidv4 = () => randomUUID();

const { exec, execFile } = require('child_process');
const crypto = require('crypto');
const cron = require('node-cron');
const db = require('./database');
const pushService = require('./push-service');
const logger = require('./logger');
const { performBackup } = require('./backup-db');
const { AccessToken: LivekitAccessToken } = require('livekit-server-sdk');

const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || 'API9wcsxsAe5aBJ';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || '3vkQebCfvynf1aPJYaV5ubKAwiMnm7ujxEwjVLsytMxB';

async function generateLivekitToken(userId, userName, roomName) {
  try {
    const at = new LivekitAccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity: String(userId),
      name: String(userName || 'Membre'),
      ttl: '6h'
    });
    at.addGrant({
      roomJoin: true,
      room: String(roomName),
      canPublish: true,
      canSubscribe: true,
      canPublishData: true
    });
    return await at.toJwt();
  } catch (err) {
    console.error('[-] Error generating LiveKit token:', err);
    return null;
  }
}

const JWT_SECRET = process.env.JWT_SECRET || (() => {
  const secretKeyFile = path.join(__dirname, 'data', 'jwt.key');
  if (fs.existsSync(secretKeyFile)) {
    return fs.readFileSync(secretKeyFile, 'utf8').trim();
  }
  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.writeFileSync(secretKeyFile, generated, { mode: 0o600 });
    console.warn('[!] WARNING: No JWT_SECRET in env. Generated persistent key in data/jwt.key');
  } catch (e) {
    console.warn('[!] WARNING: Could not persist generated JWT_SECRET to file:', e.message);
  }
  return generated;
})();
const SOS_WIDGET_SECRET = process.env.SOS_WIDGET_SECRET || (() => {
  const envFile = path.join(__dirname, ".env");
  if (fs.existsSync(envFile)) {
    const lines = fs.readFileSync(envFile, "utf8").split("\n");
    for (const l of lines) {
      if (l.trim().startsWith("SOS_WIDGET_SECRET=")) {
        return l.trim().substring("SOS_WIDGET_SECRET=".length).trim();
      }
    }
  }
  return "e94c08972f96fcec2a1ea599e4df677e8676bb2c95615d7e9af399fdf119e537";
})();
const PORT = process.env.PORT || 3000;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const server = http.createServer(app);

// Uploads directory in persistent storage
const uploadsDir = path.join(__dirname, 'data', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Remote Storage Configuration (Option 2 - SFTP / SSH)
const STORAGE_HOST = process.env.STORAGE_HOST || '162.35.166.27';
const STORAGE_USER = process.env.STORAGE_USER || 'root';
const STORAGE_REMOTE_PATH = process.env.STORAGE_REMOTE_PATH || '/root/storage_digicom/uploads';
const STORAGE_SSH_KEY = process.env.STORAGE_SSH_KEY || '/root/.ssh/id_ed25519_digicom';

function syncFileToRemoteStorage(filePath) {
  const sshOption = `ssh -i ${STORAGE_SSH_KEY} -o StrictHostKeyChecking=no`;
  const remoteTarget = `${STORAGE_USER}@${STORAGE_HOST}:${STORAGE_REMOTE_PATH}/`;
  execFile('rsync', ['-az', '-e', sshOption, filePath, remoteTarget], (err) => {
    if (err) {
      logger.warn('STORAGE', `Remote storage sync warning for ${path.basename(filePath)}: ${err.message}`);
    } else {
      logger.info('STORAGE', `File synced to remote storage: ${path.basename(filePath)}`);
    }
  });
}

function fetchFileFromRemoteStorage(fileName, localTarget) {
  return new Promise((resolve, reject) => {
    if (!fileName || !/^[a-zA-Z0-9_\.-]+$/.test(fileName) || fileName.includes('..')) {
      return reject(new Error('Invalid filename for remote storage fetch'));
    }
    const sshOption = `ssh -i ${STORAGE_SSH_KEY} -o StrictHostKeyChecking=no`;
    const remoteSource = `${STORAGE_USER}@${STORAGE_HOST}:${STORAGE_REMOTE_PATH}/${fileName}`;
    execFile('rsync', ['-avz', '-e', sshOption, remoteSource, localTarget], (err) => {
      if (err) return reject(err);
      resolve(localTarget);
    });
  });
}

function deleteFileFromRemoteStorage(fileName) {
  if (!fileName || !/^[a-zA-Z0-9_\.-]+$/.test(fileName) || fileName.includes('..')) return;
  const sshOption = `ssh -i ${STORAGE_SSH_KEY} -o StrictHostKeyChecking=no`;
  const remoteTarget = `${STORAGE_USER}@${STORAGE_HOST}`;
  const remoteFilePath = `${STORAGE_REMOTE_PATH}/${fileName}`;
  execFile('ssh', ['-i', STORAGE_SSH_KEY, '-o', 'StrictHostKeyChecking=no', remoteTarget, `rm -f ${remoteFilePath}`], (err) => {
    if (err) logger.warn('STORAGE', `Remote delete warning for ${fileName}: ${err.message}`);
    else logger.info('STORAGE', `Deleted remote file: ${fileName}`);
  });
}

function pruneLocalUploadsCache(maxAgeDays = 7) {
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const now = Date.now();

  fs.readdir(uploadsDir, async (err, files) => {
    if (err) {
      console.error('[-] Error reading uploads directory for cache pruning:', err.message);
      return;
    }

    let prunedCount = 0;
    let freedBytes = 0;
    let prunedOrphanAvatars = 0;

    // Collect all currently in-use avatars from active users and salons
    const activeAvatarSet = new Set();
    try {
      const activeUrls = await db.getAllActiveAvatarUrls();
      if (Array.isArray(activeUrls)) {
        activeUrls.forEach(url => {
          activeAvatarSet.add(path.basename(url));
        });
      }
    } catch (dbErr) {
      console.warn('[-] Could not retrieve active avatars for cleanup:', dbErr.message);
    }

    for (const file of files) {
      const isAvatar = file.startsWith('avatar_') || file.toLowerCase().includes('avatar');

      // 1. If it is an avatar file:
      if (isAvatar) {
        // If it is currently used by an active user or salon -> Keep it protected!
        if (activeAvatarSet.has(file)) continue;

        // If it is an orphan/replaced avatar no longer assigned -> Delete it to reclaim disk space!
        const filePath = path.join(uploadsDir, file);
        try {
          const stats = fs.statSync(filePath);
          fs.unlinkSync(filePath);
          deleteFileFromRemoteStorage(file);
          prunedOrphanAvatars++;
          freedBytes += stats.size;
          console.log(`[+] Purged orphan unused avatar: ${file}`);
        } catch (e) { }
        continue;
      }

      // 2. Normal media cache pruning (> 7 days)
      const filePath = path.join(uploadsDir, file);
      try {
        const stats = fs.statSync(filePath);
        if (stats.isFile()) {
          const fileAge = now - stats.mtimeMs;
          if (fileAge > maxAgeMs) {
            fs.unlinkSync(filePath);
            prunedCount++;
            freedBytes += stats.size;
            console.log(`[+] Pruned 7-day old local upload cache: ${file}`);
          }
        }
      } catch (e) { }
    }

    const freedMB = (freedBytes / (1024 * 1024)).toFixed(2);
    console.log(`[+] Maintenance completed: ${prunedCount} cache files + ${prunedOrphanAvatars} orphan avatars pruned, ${freedMB} MB freed.`);

    try {
      const { sendTelegramAlert } = require('./telegram-notifier');
      const nowStr = new Date().toLocaleString('fr-FR', {
        timeZone: 'Africa/Porto-Novo',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });

      const alertMsg = [
        '🧹 <b>[DigiCom] Maintenance Nocturne du Stockage</b>',
        '',
        '✅ <b>Statut :</b> Nettoyage terminé avec succès',
        `⏱️ <b>Date & Heure :</b> ${nowStr}`,
        `🗑️ <b>Fichiers temporaires purgés :</b> ${prunedCount} (> ${maxAgeDays} jours)`,
        `👤 <b>Avatars orphelins supprimés :</b> ${prunedOrphanAvatars}`,
        `💾 <b>Espace disque total libéré :</b> ${freedMB} Mo`,
        '🛡️ <i>Les avatars actuellement utilisés restent intacts et protégés.</i>'
      ].join('\n');

      await sendTelegramAlert(alertMsg);
    } catch (telegramErr) {
      console.warn('[-] Telegram cache notification error:', telegramErr.message);
    }
  });
}

// Schedule daily automated encrypted database backup at 03:30 AM every night (Only on worker 0 or standalone to avoid duplicate backups)
const isPrimaryWorkerOrStandalone = !process.env.IS_STICKY_WORKER || process.env.WORKER_INDEX === '0';
if (isPrimaryWorkerOrStandalone) {
  cron.schedule('30 3 * * *', () => {
    console.log('[*] Triggering scheduled nightly database backup at 03:30 AM...');
    performBackup().catch(err => console.error('[-] Scheduled backup error:', err));
  }, { timezone: 'Africa/Porto-Novo' });

  // Schedule nightly 7-day local upload cache pruning at 04:00 AM every night
  cron.schedule('0 4 * * *', () => {
    console.log('[*] Triggering scheduled nightly 7-day local upload cache pruning at 04:00 AM...');
    pruneLocalUploadsCache(7);
  }, { timezone: 'Africa/Porto-Novo' });

  // Schedule nightly Web Push subscription hygiene at 04:15 AM every night
  cron.schedule('15 4 * * *', () => {
    console.log('[*] Triggering scheduled nightly Web Push subscription hygiene at 04:15 AM...');
    try {
      const { runPushHygiene } = require('./push-hygiene-cron');
      if (typeof runPushHygiene === 'function') {
        runPushHygiene().catch(err => console.error('[-] Scheduled push hygiene error:', err.message));
      }
    } catch (hygieneErr) {
      console.error('[-] Failed to load push-hygiene-cron:', hygieneErr.message);
    }
  }, { timezone: 'Africa/Porto-Novo' });
}

const allowedOrigins = [
  'https://chat.digiroys.app',
  'https://digicom.digiroys.app',
  'https://meet.digiroys.app',
  'https://rebonly.com',
  'https://www.rebonly.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
];

function isOriginAllowed(origin) {
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.endsWith('.digiroys.app') || parsed.hostname === 'digiroys.app') return true;
  } catch (e) { }
  return false;
}

// Socket.io with strict whitelisted CORS and heartbeat
const io = new Server(server, {
  pingInterval: 20000,
  pingTimeout: 35000,
  cors: {
    origin: (origin, cb) => {
      cb(null, isOriginAllowed(origin));
    },
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// Setup Redis distributed adapter if REDIS_URL is provided (Multi-server & Cluster ready)
const REDIS_URL = process.env.REDIS_URL || '';
if (REDIS_URL) {
  try {
    const { createAdapter } = require('@socket.io/redis-adapter');
    const Redis = require('ioredis');
    const pubClient = new Redis(REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true });
    const subClient = pubClient.duplicate();

    Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
      io.adapter(createAdapter(pubClient, subClient));
      logger.info('REDIS', 'Socket.IO Redis Adapter connected & active for distributed real-time scaling.');
    }).catch((err) => {
      logger.warn('REDIS', `Could not connect to Redis adapter: ${err.message}. Defaulting to in-memory adapter.`);
    });
  } catch (err) {
    logger.warn('REDIS', `Redis adapter initialization error: ${err.message}`);
  }
}

app.use(cors({
  origin: (origin, cb) => {
    if (isOriginAllowed(origin)) {
      cb(null, true);
    } else {
      cb(new Error('Origine non autorisée par la politique CORS DigiCom'));
    }
  },
  credentials: true
}));
const compression = require('compression');
app.use(compression());
app.use((req, res, next) => {
  // 1. HTTP Strict Transport Security (HSTS) - Enforce HTTPS for 1 year
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

  // 2. Prevent MIME type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // 3. Anti-Clickjacking: Disallow external domains from framing DigiCom
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  // 4. Referrer Policy: Protect user privacy on external links
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // 5. Permissions Policy: Grant camera, mic, display-capture, fullscreen, autoplay for WebRTC and self-hosted Jitsi (meet.digiroys.app)
  res.setHeader(
    'Permissions-Policy',
    'camera=(self "https://meet.digiroys.app"), microphone=(self "https://meet.digiroys.app"), display-capture=(self "https://meet.digiroys.app"), fullscreen=(self "https://meet.digiroys.app"), autoplay=(self "https://meet.digiroys.app"), geolocation=(), payment=()'
  );

  // 6. Cross-Origin Isolation (Safe for Jitsi WebRTC)
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  // 7. Content Security Policy (Hardened against script injection and exfiltration)
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self' https://meet.digiroys.app; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://meet.digiroys.app https://static.cloudflareinsights.com blob:; script-src-elem 'self' 'unsafe-inline' 'unsafe-eval' https://meet.digiroys.app https://static.cloudflareinsights.com blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' wss://chat.digiroys.app https://chat.digiroys.app wss://meet.digiroys.app https://meet.digiroys.app https://cloudflareinsights.com stun: turn: turns: chat.digiroys.app:* meet.digiroys.app:* 162.35.55.134:* *.google.com:* blob:; frame-src 'self' https://meet.digiroys.app; object-src 'none';"
  );
  next();
});

// RFC 9116 security.txt Endpoint
app.get('/.well-known/security.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(__dirname, '..', 'public', '.well-known', 'security.txt'));
});

// Google Digital Asset Links for TWA (Trusted Web Activity)
app.get('/.well-known/assetlinks.json', (req, res) => {
  const filePath = path.join(__dirname, '..', 'public', '.well-known', 'assetlinks.json');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'application/json; charset=UTF-8');
    res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400');
    return res.sendFile(filePath);
  }
  return res.status(404).json({ error: "assetlinks.json non trouve" });
});

app.use(express.json());
app.use(cookieParser());

function setStaticCacheHeaders(res, filePath) {
  // 1. Dynamic Entry Points: sw.js must always be fresh
  if (filePath.includes('sw.js')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  } else if (filePath.endsWith('.html')) {
    // Decoupled caching for index.html: enables instant disk cache restore + background revalidation
    res.setHeader('Cache-Control', 'no-cache, stale-while-revalidate=86400');
    res.setHeader('Pragma', 'no-cache');
  }
  // 2. Immutable Fonts
  else if (filePath.match(/\.(woff2?|ttf|eot|otf)$/i)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  // 3. Modern Next-Gen Images & Media
  else if (filePath.match(/\.(webp|png|jpe?g|svg|ico|gif)$/i)) {
    res.setHeader('Cache-Control', 'public, max-age=2592000, stale-while-revalidate=86400');
  }
  // 4. Versioned CSS & JS Assets
  else if (filePath.match(/\.(css|js)$/i)) {
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
  }
  // 5. Web App Manifest
  else if (filePath.endsWith('manifest.json')) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }
}

// Dedicated Subdomain Showcase Handler for digicom.digiroys.app / digiroys.app
app.use((req, res, next) => {
  const host = (req.hostname || req.headers.host || "").toLowerCase();
  const isShowcaseHost = host.includes("digicom.digiroys.app") ||
                         host === "digiroys.app" ||
                         host.endsWith(".digiroys.app") && !host.includes("chat.digiroys.app") && !host.includes("wari.") && !host.includes("meet.");

  if (isShowcaseHost) {
    if (req.path === "/" || req.path === "/index.html") {
      res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
      return res.sendFile(path.join(__dirname, "..", "public", "landing.html"));
    }
    if (req.path === "/sitemap.xml") {
      res.setHeader("Content-Type", "application/xml; charset=UTF-8");
      res.setHeader("Cache-Control", "public, max-age=3600");
      try {
        const sitemapPath = path.join(__dirname, "..", "public", "sitemap-digicom.xml");
        const landingPath = path.join(__dirname, "..", "public", "landing.html");
        const latestDate = fs.existsSync(landingPath)
          ? fs.statSync(landingPath).mtime.toISOString().slice(0, 10)
          : new Date().toISOString().slice(0, 10);
        const xml = fs.readFileSync(sitemapPath, "utf8").replace(
          /<loc>https:\/\/digicom\.digiroys\.app\/<\/loc>\s*<lastmod>[^<]+<\/lastmod>/,
          `<loc>https://digicom.digiroys.app/</loc>\n        <lastmod>${latestDate}</lastmod>`
        );
        return res.send(xml);
      } catch (e) {
        return res.sendFile(path.join(__dirname, "..", "public", "sitemap-digicom.xml"));
      }
    }
    if (req.path === "/robots.txt") {
      res.setHeader("Content-Type", "text/plain; charset=UTF-8");
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.sendFile(path.join(__dirname, "..", "public", "robots-digicom.txt"));
    }
  } else {
    // App host (chat.digiroys.app): prevent 404 on /robots.txt & /sitemap.xml and consolidate SEO to digicom.digiroys.app
    if (req.path === "/robots.txt") {
      res.setHeader("Content-Type", "text/plain; charset=UTF-8");
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.send([
        "# Robots.txt — DigiCom App (chat.digiroys.app)",
        "User-agent: *",
        "Allow: /.well-known/",
        "Allow: /landing",
        "Allow: /avis",
        "Allow: /conditions-utilisation",
        "Allow: /politique-confidentialite",
        "Allow: /mentions-legales",
        "Allow: /suppression-compte",
        "Disallow: /api/",
        "Disallow: /uploads/",
        "",
        "Sitemap: https://digicom.digiroys.app/sitemap.xml",
        ""
      ].join("\n"));
    }
    if (req.path === "/sitemap.xml") {
      return res.redirect(301, "https://digicom.digiroys.app/sitemap.xml");
    }
  }

  // Explicit Landing Showcase routes accessible from any host (e.g. chat.digiroys.app/landing)
  if (req.path === "/llms.txt" || req.path === "/.well-known/llms.txt") {
    res.setHeader("Content-Type", "text/plain; charset=UTF-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "llms.txt"));
  }
  if (req.path === "/llms-full.txt" || req.path === "/.well-known/llms-full.txt") {
    res.setHeader("Content-Type", "text/plain; charset=UTF-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "llms-full.txt"));
  }
  if (req.path === "/landing" || req.path === "/landing.html" || req.path === "/presentation" || req.path === "/vitrine") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "landing.html"));
  }
  if (req.path === "/associations-et-tontines" || req.path === "/associations-et-tontines.html") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "associations-et-tontines.html"));
  }
  if (req.path === "/messagerie-equipe-pme" || req.path === "/messagerie-equipe-pme.html") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "messagerie-equipe-pme.html"));
  }
  if (req.path === "/freelances-et-formateurs" || req.path === "/freelances-et-formateurs.html") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "freelances-et-formateurs.html"));
  }
  if (req.path === "/DigiCom.apk") {
    const apkPath = path.join(__dirname, "..", "public", "DigiCom.apk");
    if (fs.existsSync(apkPath)) {
      res.setHeader("Content-Type", "application/vnd.android.package-archive");
      res.setHeader("Content-Disposition", 'attachment; filename="DigiCom.apk"');
      res.setHeader("Cache-Control", "no-cache");
      return res.sendFile(apkPath);
    }
  }
  if (req.path === "/DigiCom.aab" || req.path === "/app-release-bundle.aab") {
    const aabPath = path.join(__dirname, "..", "public", "DigiCom.aab");
    if (fs.existsSync(aabPath)) {
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", 'attachment; filename="DigiCom-release.aab"');
      res.setHeader("Cache-Control", "no-cache");
      return res.sendFile(aabPath);
    }
  }
  if (req.path === "/suppression-compte" || req.path === "/delete-account") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "suppression-compte.html"));
  }
  if (req.path === "/conditions-utilisation" || req.path === "/conditions-utilisation.html" || req.path === "/cgu" || req.path === "/terms") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "conditions-utilisation.html"));
  }
  if (req.path === "/politique-confidentialite" || req.path === "/politique-confidentialite.html" || req.path === "/privacy-policy" || req.path === "/privacy") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "politique-confidentialite.html"));
  }
  if (req.path === "/mentions-legales" || req.path === "/mentions-legales.html" || req.path === "/legal") {
    res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
    return res.sendFile(path.join(__dirname, "..", "public", "mentions-legales.html"));
  }
  next();
});

// Ultra-Fast Pre-Compressed Brotli (.br) & Gzip (.gz) Asset Handler
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const acceptEncoding = req.headers['accept-encoding'] || '';
  const reqPath = req.path === '/' ? '/index.html' : req.path;
  const filePath = path.join(__dirname, '..', 'public', reqPath);

  if (acceptEncoding.includes('br') && fs.existsSync(filePath + '.br')) {
    if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
    else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=UTF-8');
    else if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    else if (filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json; charset=UTF-8');
    res.setHeader('Content-Encoding', 'br');
    res.setHeader('Vary', 'Accept-Encoding');
    setStaticCacheHeaders(res, filePath);
    return res.sendFile(filePath + '.br');
  } else if (acceptEncoding.includes('gzip') && fs.existsSync(filePath + '.gz')) {
    if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
    else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=UTF-8');
    else if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    else if (filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json; charset=UTF-8');
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    setStaticCacheHeaders(res, filePath);
    return res.sendFile(filePath + '.gz');
  }
  next();
});

// Static Files with High-Performance Caching Policy (Audited for Lighthouse & GTmetrix)
app.use(express.static(path.join(__dirname, '..', 'public'), {
  etag: true,
  setHeaders: setStaticCacheHeaders
}));
app.use('/widget', express.static(path.join(__dirname, '..', 'widget'), {
  etag: true,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
}));
app.get('/uploads/:filename', async (req, res) => {
  const rawParam = req.params.filename || '';
  const fileName = path.basename(rawParam);

  // Strict filename validation: alphanumeric, underscore, dash, dot only. No traversal.
  if (!/^[a-zA-Z0-9_\.-]+$/.test(fileName) || fileName.includes('..') || rawParam !== fileName) {
    return res.status(400).send('Nom de fichier invalide');
  }

  const ext = path.extname(fileName).toLowerCase();
  const safeInlineExts = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.m4v', '.3gp', '.3gpp', '.mov', '.mkv', '.webm', '.weba', '.mp3', '.ogg', '.opus', '.aac', '.wav', '.m4a'];
  const dangerousExts = ['.html', '.htm', '.svg', '.xml', '.php', '.phtml', '.sh', '.bash', '.exe', '.bat', '.cmd', '.js', '.mjs', '.vbs'];

  if (dangerousExts.includes(ext)) {
    return res.status(403).send('Type de fichier interdit');
  }

  const localFile = path.join(uploadsDir, fileName);

  if (!fs.existsSync(localFile)) {
    try {
      console.log('[+] File missing locally, fetching on-demand from remote storage VPS:', fileName);
      await fetchFileFromRemoteStorage(fileName, localFile);
    } catch (err) {
      console.error('[-] Failed to fetch remote file:', err.message);
      return res.status(404).send('Fichier introuvable');
    }
  }

  if (fs.existsSync(localFile)) {
    // If WebM voice note, check and auto-repair duplicate 0x1A glitch if present on disk
    if (ext === '.webm') {
      try {
        const headerBuf = Buffer.alloc(4);
        const fd = fs.openSync(localFile, 'r');
        fs.readSync(fd, headerBuf, 0, 4, 0);
        fs.closeSync(fd);
        if (headerBuf[0] === 0x1a && headerBuf[1] === 0x1a && headerBuf[2] === 0x45 && headerBuf[3] === 0xdf) {
          const rawBuf = fs.readFileSync(localFile);
          fs.writeFileSync(localFile, rawBuf.subarray(1));
          logger.info('UPLOAD', `Repaired duplicated 0x1A WebM header in: ${fileName}`);
        }
      } catch (err) { }
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (fileName.toLowerCase().includes('avatar')) {
      res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }

    // Explicit audio content-type for voice notes to avoid mobile WebKit/Chromium audio rejection
    if (ext === '.webm' && fileName.toLowerCase().includes('voice_')) {
      res.setHeader('Content-Type', 'audio/webm');
    } else if (ext === '.m4a' || (ext === '.mp4' && fileName.toLowerCase().includes('voice_'))) {
      res.setHeader('Content-Type', 'audio/mp4');
    } else if (ext === '.ogg' && fileName.toLowerCase().includes('voice_')) {
      res.setHeader('Content-Type', 'audio/ogg');
    }

    const wantsDownload = req.query && (req.query.download === '1' || req.query.download === 'true');
    if (wantsDownload || !safeInlineExts.includes(ext)) {
      const requestedName = (req.query && req.query.name) ? path.basename(String(req.query.name)) : fileName;
      const safeDispName = (requestedName || fileName).replace(/["\r\n]/g, '');
      res.setHeader('Content-Disposition', `attachment; filename="${safeDispName}"`);
    }
    return res.sendFile(localFile);
  } else {
    return res.status(404).send('Fichier introuvable');
  }
});

// In-memory O(1) ban & purge sets (warmed from DB at startup and updated live by SuperAdmin)
const bannedUserIds = new Set();
const deletedUserIds = new Set();

setTimeout(() => {
  db.getAllUsersForAdmin().then(users => {
    (users || []).forEach(u => {
      if (Number(u.is_banned) === 1) {
        bannedUserIds.add(String(u.id));
      }
    });
  }).catch(err => console.warn('[-] Could not warm bannedUserIds cache:', err.message));
}, 500);

// Auth Middleware Helper
function authenticateToken(req, res, next) {
  let token = req.cookies && req.cookies.digicom_token;
  if (!token && req.headers.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer') {
      token = parts[1];
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Non authentifié' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: 'Session invalide ou expirée' });
    const uid = String(user.id || '');
    if (deletedUserIds.has(uid)) {
      res.clearCookie('digicom_token', { path: '/' });
      return res.status(401).json({ error: 'Ce compte a été supprimé.', banned: true });
    }
    if (bannedUserIds.has(uid)) {
      res.clearCookie('digicom_token', { path: '/' });
      return res.status(403).json({ error: 'Votre compte a été suspendu par l\'administrateur.', banned: true });
    }
    req.user = user;
    next();
  });
}

// Support Widget & Normal User Dual-Auth Middleware
function authenticateSupportOrUser(req, res, next) {
  let token = req.cookies && req.cookies.digicom_token;
  if (!token && req.headers.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && parts[0] === 'Bearer') {
      token = parts[1];
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Non authentifié' });
  }

  // 1. Essai session utilisateur standard Digicom
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (!err && user) {
      req.user = user;
      return next();
    }

    // 2. Essai session invité RebOnly Support (HMAC)
    if (SOS_WIDGET_SECRET) {
      jwt.verify(token, SOS_WIDGET_SECRET, (wErr, decoded) => {
        if (!wErr && decoded && decoded.scope === 'guest_support') {
          req.user = {
            id: decoded.sub,
            username: decoded.name || 'Visiteur',
            role: 'guest_support',
            isGuestSupport: true
          };
          return next();
        }
        return res.status(403).json({ error: 'Session invalide ou expirée' });
      });
    } else {
      return res.status(403).json({ error: 'Session invalide ou expirée' });
    }
  });
}

async function requireSalonMember(req, res, next) {
  try {
    const salonId = req.params.id;
    if (!salonId) return res.status(400).json({ error: 'Identifiant du salon manquant' });
    if (req.user && req.user.role === 'admin') return next();
    const members = await db.getSalonMembers(salonId);
    if (!members || !members.some(m => m.id === req.user.id)) {
      return res.status(403).json({ error: 'Accès interdit : vous n\'êtes pas membre de ce Salon' });
    }
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// ==========================================
// In-Memory Rate Limiting & Anti-Brute-Force Guard
// ==========================================
const rateLimitMap = new Map();

/**
 * Standard sliding-window rate limit checker
 */
function isRateLimited(key, maxRequests = 10, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  if (entry.count >= maxRequests) {
    return true;
  }
  entry.count++;
  return false;
}

/**
 * Check if a specific key (IP or user) is currently locked out
 */
function isAccountLocked(key, maxAttempts = 5) {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry) return false;
  if (now > entry.resetAt) {
    rateLimitMap.delete(key);
    return false;
  }
  return entry.count >= maxAttempts;
}

/**
 * Record a failed authentication attempt (dual-keyed: IP & username)
 */
async function recordFailedAuth(clientIp, username) {
  const windowMs = 15 * 60 * 1000; // 15-minute lock window
  const maxAttempts = 5;
  const now = Date.now();

  const ipKey = `auth_fail_ip_${clientIp}`;
  const userKey = `auth_fail_usr_${username}`;

  // Increment for IP
  const ipEntry = rateLimitMap.get(ipKey);
  const ipCount = (!ipEntry || now > ipEntry.resetAt) ? 1 : ipEntry.count + 1;
  rateLimitMap.set(ipKey, { count: ipCount, resetAt: (!ipEntry || now > ipEntry.resetAt) ? (now + windowMs) : ipEntry.resetAt });

  // Increment for User
  const userEntry = rateLimitMap.get(userKey);
  const userCount = (!userEntry || now > userEntry.resetAt) ? 1 : userEntry.count + 1;
  rateLimitMap.set(userKey, { count: userCount, resetAt: (!userEntry || now > userEntry.resetAt) ? (now + windowMs) : userEntry.resetAt });

  // Dispatch security alert on exactly the 5th failed attempt
  if (ipCount === maxAttempts || userCount === maxAttempts) {
    try {
      const { sendTelegramAlert } = require('./telegram-notifier');
      const nowStr = new Date().toLocaleString('fr-FR', {
        timeZone: 'Africa/Porto-Novo',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });

      const alertMsg = [
        '🚨 <b>[DigiCom Sécurité] Brute-Force Détecté & Verrouillé</b>',
        '',
        '⚠️ <b>Événement :</b> 5 échecs consécutifs de connexion',
        `👤 <b>Compte ciblé :</b> <code>${username || 'inconnu'}</code>`,
        `🌐 <b>Adresse IP :</b> <code>${clientIp}</code>`,
        `⏱️ <b>Date & Heure :</b> ${nowStr}`,
        '🔒 <b>Mesure :</b> Verrouillage automatique de 15 minutes',
        '🛡️ <i>Les tentatives suivantes seront immédiatement bloquées.</i>'
      ].join('\n');

      await sendTelegramAlert(alertMsg);
    } catch (e) {
      console.warn('[-] Brute-force alert dispatch error:', e.message);
    }
  }

  return { ipCount, userCount };
}

/**
 * Clear failed attempt locks on successful authentication
 */
function clearAuthLock(clientIp, username) {
  rateLimitMap.delete(`auth_fail_ip_${clientIp}`);
  if (username) {
    rateLimitMap.delete(`auth_fail_usr_${username}`);
  }
}

/**
 * Periodic cleanup of expired rate limit entries every 5 minutes to prevent memory leaks
 */
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateLimitMap.entries()) {
    if (now > entry.resetAt) {
      rateLimitMap.delete(key);
    }
  }
}, 5 * 60 * 1000);

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return String(forwarded).split(',')[0].trim();
  }
  return req.ip || (req.socket && req.socket.remoteAddress) || '127.0.0.1';
}

function generateToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, displayName: user.display_name },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function generateUserInviteCode(user) {
  if (!user || !user.id || !user.username) return '';
  const cleanUser = String(user.username).trim().toLowerCase();
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`digicom_invite_v1:${user.id}:${cleanUser}`)
    .digest('hex')
    .slice(0, 10);
  return `${cleanUser}.ik_${sig}`;
}

function parseAndVerifyInviteInput(rawInvite, targetUser) {
  const raw = String(rawInvite || '').trim().replace(/^@+/, '');
  const parts = raw.split('.ik_');
  const cleanUsername = (parts[0] || '').trim().toLowerCase();
  const providedSig = (parts[1] || '').trim().toLowerCase();
  if (!targetUser || !providedSig) {
    return { cleanUsername, isVerified: false };
  }
  const expectedCode = generateUserInviteCode(targetUser);
  const expectedSig = expectedCode.split('.ik_')[1] || '';
  const isVerified = expectedSig.length > 0 && providedSig === expectedSig;
  return { cleanUsername, isVerified };
}

// ---------------- REST API ROUTES ----------------

// 1. Initial State & Setup Status
app.get('/api/status', async (req, res) => {
  try {
    const count = await db.getUserCount();
    res.json({
      initialized: count > 0,
      appName: 'DigiCom',
      vapidPublicKey: pushService.getPublicKey()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Diagnostic Test Token Generator for WebRTC & SFU Verification
app.get('/api/test-token', async (req, res) => {
  try {
    const roomName = req.query.room || `test_room_${Date.now()}`;
    const identity = req.query.identity || `diag_user_${Math.floor(Math.random() * 10000)}`;
    const token = await generateLivekitToken(identity, identity, roomName);
    res.json({ ok: true, roomName, identity, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// System Log Viewer & Exporter Endpoint (Admin Only & Authenticated)
app.get('/api/logs', authenticateToken, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Accès réservé aux administrateurs' });
  }
  const download = req.query.download === '1' || req.query.download === 'true';
  if (download) {
    const logPath = logger.getLogFilePath();
    if (fs.existsSync(logPath)) {
      return res.download(logPath, `digicom_${new Date().toISOString().slice(0, 10)}.log`);
    }
    return res.status(404).send('Log file not found');
  }
  const lines = parseInt(req.query.lines) || 200;
  const logs = logger.readLogFile(lines);
  if (req.query.json === '1') {
    return res.json({ success: true, count: logs.length, logs });
  }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(logs.join('\n'));
});

// Client & Service Worker Log Collector Endpoint (Rate Limited)
app.post('/api/client-log', (req, res) => {
  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  if (isRateLimited(`client_log_${clientIp}`, 60, 60 * 1000)) {
    return res.status(429).json({ error: 'Trop de requêtes de journalisation' });
  }
  const { level = 'info', tag = 'CLIENT', message = '', data = null } = req.body || {};
  const safeTag = String(tag).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20);
  const safeMessage = String(message).slice(0, 500);
  if (level === 'error') {
    logger.error(safeTag, safeMessage, data);
  } else if (level === 'warn') {
    logger.warn(safeTag, safeMessage, data);
  } else {
    logger.info(safeTag, safeMessage, data);
  }
  res.json({ success: true });
});

// 1b. Link Preview (Open Graph metadata scraper with SSRF Protection & Caching)
const linkPreviewServerCache = new Map();
const LINK_PREVIEW_CACHE_TTL = 3600 * 2000; // 2 hours

app.get('/api/link-preview', authenticateToken, async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: 'Missing url param' });

  // Basic URL validation
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return res.status(400).json({ error: 'Invalid protocol' });
    }
    // Block private/internal IPs & container hostnames (SSRF protection)
    const hostname = parsedUrl.hostname.toLowerCase();
    const blocked = ['localhost', '127.0.0.1', '0.0.0.0', '::1', 'n8n', 'traefik', 'digicom'];
    if (
      blocked.includes(hostname) ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.onion') ||
      /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.|169\.254\.)/.test(hostname) ||
      !hostname.includes('.')
    ) {
      return res.status(403).json({ error: 'Forbidden URL' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }

  const normalizedUrl = parsedUrl.toString();
  const cached = linkPreviewServerCache.get(normalizedUrl);
  if (cached && (Date.now() - cached.timestamp < LINK_PREVIEW_CACHE_TTL)) {
    return res.json(cached.data);
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);

    const isSocial = /facebook\.com|instagram\.com|linkedin\.com|tiktok\.com|twitter\.com|x\.com|threads\.net/i.test(parsedUrl.hostname);
    const userAgent = isSocial
      ? 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php) Facebot Twitterbot/1.0 WhatsApp/2.23.20'
      : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

    const fetchRes = await fetch(normalizedUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': userAgent,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      redirect: 'manual' // Prevent SSRF redirect bypass to internal networks
    });
    clearTimeout(timeout);

    if (fetchRes.status >= 300 && fetchRes.status < 400) {
      return res.status(400).json({ error: 'Redirections externes non supportées' });
    }

    const contentType = fetchRes.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) {
      const fallback = { url: normalizedUrl, title: parsedUrl.hostname, description: null, image: null, domain: parsedUrl.hostname };
      linkPreviewServerCache.set(normalizedUrl, { data: fallback, timestamp: Date.now() });
      return res.json(fallback);
    }

    const html = await fetchRes.text();

    const decodeEntities = (str) => {
      if (!str) return null;
      return str
        .replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
        .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#039;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&eacute;/g, 'é')
        .replace(/&egrave;/g, 'è')
        .replace(/&agrave;/g, 'à')
        .replace(/&ecirc;/g, 'ê')
        .replace(/&ocirc;/g, 'ô')
        .replace(/&ccedil;/g, 'ç')
        .trim();
    };

    // Parse Open Graph & Twitter & meta tags
    const getMeta = (property) => {
      const match = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`, 'i'))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`, 'i'));
      return match ? decodeEntities(match[1]) : null;
    };

    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const rawTitle = getMeta('og:title') || getMeta('twitter:title') || (titleMatch ? titleMatch[1] : parsedUrl.hostname);
    const title = decodeEntities(rawTitle);
    const description = getMeta('og:description') || getMeta('twitter:description') || getMeta('description');
    let image = getMeta('og:image') || getMeta('twitter:image') || getMeta('image');

    // Convert relative image URL to absolute
    if (image && !image.startsWith('http')) {
      try {
        image = new URL(image, parsedUrl.origin).toString();
      } catch (e) {
        image = null;
      }
    }

    const result = {
      url: normalizedUrl,
      title: title || parsedUrl.hostname,
      description: description ? description.substring(0, 200) : null,
      image: image || null,
      domain: parsedUrl.hostname.replace(/^www\./, '')
    };

    linkPreviewServerCache.set(normalizedUrl, { data: result, timestamp: Date.now() });
    if (linkPreviewServerCache.size > 500) {
      const firstKey = linkPreviewServerCache.keys().next().value;
      linkPreviewServerCache.delete(firstKey);
    }

    return res.json(result);
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(408).json({ error: 'Timeout fetching URL' });
    }
    const fallback = { url: normalizedUrl, title: parsedUrl.hostname, description: null, image: null, domain: parsedUrl.hostname };
    return res.json(fallback);
  }
});



// 2. Initial Setup (Create first Admin)
app.post('/api/setup', async (req, res) => {
  try {
    const count = await db.getUserCount();
    if (count > 0) {
      return res.status(400).json({ error: 'DigiCom est déjà initialisé. Veuillez vous connecter.' });
    }

    const { username, displayName, password } = req.body;
    if (!username || !password || password.length < 6) {
      return res.status(400).json({ error: 'Identifiant et mot de passe (min 6 caractères) requis.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const userId = 'admin_' + Date.now();
    await db.createUser({
      id: userId,
      username,
      displayName: displayName || username,
      passwordHash,
      role: 'admin'
    });

    const user = { id: userId, username, display_name: displayName || username, role: 'admin' };
    user.inviteCode = generateUserInviteCode(user);
    const token = generateToken(user);
    const isHttps = process.env.NODE_ENV === 'production' || req.secure || req.headers['x-forwarded-proto'] === 'https';

    res.cookie('digicom_token', token, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60 * 1000
    });

    res.json({ success: true, user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Login (Protected with Dual-Key Rate Limiting & Anti-Brute-Force Lockout)
app.post('/api/login', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Veuillez saisir votre pseudo et mot de passe.' });
    }

    const cleanUsername = String(username).trim().toLowerCase().replace(/^@/, '');

    // 1. Check if IP or username is locked out
    if (isAccountLocked(`auth_fail_ip_${clientIp}`, 5) || isAccountLocked(`auth_fail_usr_${cleanUsername}`, 5)) {
      return res.status(429).json({
        error: 'Trop de tentatives de connexion échouées. Par sécurité, l\'accès est temporairement verrouillé pendant 15 minutes.'
      });
    }

    const user = await db.getUserByUsername(cleanUsername);
    if (!user) {
      await recordFailedAuth(clientIp, cleanUsername);
      return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect.' });
    }

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      await recordFailedAuth(clientIp, cleanUsername);
      return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect.' });
    }

    if (Number(user.is_banned) === 1 || bannedUserIds.has(String(user.id))) {
      bannedUserIds.add(String(user.id));
      return res.status(403).json({
        error: 'Votre compte a été suspendu par l\'administrateur.',
        banned: true
      });
    }

    // Login successful: clear any previous failed attempt locks
    clearAuthLock(clientIp, cleanUsername);

    const token = generateToken(user);
    const isHttps = process.env.NODE_ENV === 'production' || req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie('digicom_token', token, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60 * 1000
    });

    res.json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        avatarUrl: user.avatar_url,
        avatar_url: user.avatar_url,
        role: user.role,
        hasRecoveryPin: !!user.recovery_pin_hash,
        hasBackupKey: !!user.backup_key_hash,
        inviteCode: generateUserInviteCode(user)
      },
      token
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sovereign Backup Key Helpers (Option 1: Zero-Email Self-Recovery)
const BACKUP_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateBackupKey() {
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += BACKUP_KEY_ALPHABET[crypto.randomInt(0, BACKUP_KEY_ALPHABET.length)];
    part2 += BACKUP_KEY_ALPHABET[crypto.randomInt(0, BACKUP_KEY_ALPHABET.length)];
  }
  return `DIGI-${part1}-${part2}`;
}

function normalizeBackupKeyInput(raw) {
  let clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) {
    clean = 'DIGI' + clean;
  }
  return clean;
}

const BACKUP_DL_SECRET_KEY = crypto.createHash('sha256').update(String(JWT_SECRET) + ':digicom-backup-dl-v1').digest();

function createBackupKeyDownloadToken(username, backupKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', BACKUP_DL_SECRET_KEY, iv);
  const payload = JSON.stringify({
    u: String(username || 'membre'),
    k: String(backupKey || ''),
    exp: Date.now() + 30 * 60 * 1000
  });
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function verifyBackupKeyDownloadToken(token) {
  try {
    const buf = Buffer.from(String(token || ''), 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', BACKUP_DL_SECRET_KEY, iv);
    decipher.setAuthTag(tag);
    const raw = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    const data = JSON.parse(raw);
    if (!data || !data.k || !data.exp || Date.now() > data.exp) return null;
    return data;
  } catch (e) {
    return null;
  }
}

app.get('/api/auth/download-backup-key', (req, res) => {
  const token = req.query && req.query.t;
  const parsed = verifyBackupKeyDownloadToken(token);
  if (!parsed) {
    return res.status(400).type('text/plain; charset=utf-8').send('Lien de téléchargement expiré ou invalide.');
  }
  const safeUsername = String(parsed.u || 'membre').replace(/[^a-zA-Z0-9_.-]/g, '') || 'membre';
  const fileName = `digicom-cle-secours-${safeUsername}.txt`;
  const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'UTC' }) + ' UTC';
  const body = [
    '============================================',
    '  DIGICOM — CLE DE SECOURS PERSONNELLE',
    '============================================',
    `Compte         : @${safeUsername}`,
    `Cle de secours : ${parsed.k}`,
    `Generee le     : ${dateStr}`,
    '',
    'Conservez ce fichier en lieu sur.',
    'Cette cle unique vous permet de reinitialiser votre mot de passe',
    'sur https://chat.digiroys.app meme si vous oubliez votre code PIN.',
    '============================================',
    ''
  ].join('\r\n');

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res.status(200).send(body);
});

// 3b. Public Self Registration Endpoint (Rate Limited: 5 attempts per 10 minutes)
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, displayName, password, inviteUsername, recoveryPin } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Veuillez renseigner un pseudo et un mot de passe.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
    }
    const cleanPin = String(recoveryPin || '').trim();
    if (!/^[0-9]{4,8}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'Veuillez définir un Code PIN de secours obligatoire (4 à 8 chiffres).' });
    }
    const cleanUsername = username.toLowerCase().trim().replace(/^@+/, '').replace(/[^a-z0-9_.-]/g, '');
    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Le pseudo doit contenir au moins 3 caractères (lettres, chiffres, _.-).' });
    }

    // Rate-limit check (5 attempts per 10 minutes window)
    const clientIp = getClientIp(req);
    if (isRateLimited(`register_${clientIp}`, 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de tentatives d\'inscription depuis cette adresse. Veuillez patienter 10 minutes avant de réessayer.' });
    }

    const existing = await db.getUserByUsername(cleanUsername);
    if (existing) {
      return res.status(400).json({ error: 'Ce pseudo est déjà pris. Veuillez en choisir un autre.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const pinHash = await bcrypt.hash(cleanPin, 10);
    const plainBackupKey = generateBackupKey();
    const backupKeyHash = await bcrypt.hash(normalizeBackupKeyInput(plainBackupKey), 10);

    const userId = 'usr_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    await db.createUser({
      id: userId,
      username: cleanUsername,
      displayName: displayName || cleanUsername,
      passwordHash,
      role: 'family'
    });

    await db.setUserRecoveryPin(userId, pinHash);
    await db.setUserBackupKey(userId, backupKeyHash);

    const newUser = await db.getUserById(userId);

    // Link contacts if registration came from an invite link
    if (inviteUsername) {
      try {
        const cleanInvite = String(inviteUsername).trim().replace(/^@+/, '').split('.ik_')[0].toLowerCase();
        const cleanInvite = String(inviteUsername).trim().replace(/^@+/, '').split(/\.i[kt]_/)[0].toLowerCase();
        const inviter = await db.getUserByUsername(cleanInvite);
        if (inviter && inviter.id !== userId) {
          const { isVerified } = parseAndVerifyInviteInput(inviteUsername, inviter);
          const { isVerified } = await verifyOrConsumeInviteInput(inviteUsername, inviter, userId);
          if (isVerified) {
            // 1. Mutually connect both users directly (cryptographically verified invite link)
            await db.addContact(userId, inviter.id);

            // 2. Insert auto-accepted request record for tracking
            const reqId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
            await db.run(
              `INSERT INTO contact_requests (id, sender_id, receiver_id, status, created_at) VALUES (?, ?, ?, 'accepted', ?)`,
              [reqId, inviter.id, userId, new Date().toISOString()]
            ).catch(() => { });

            // 3. Real-time Socket.io dispatch to both users
            io.to(`user_${inviter.id}`).emit('contact_added', { contact: newUser });
            io.to(`user_${userId}`).emit('contact_added', { contact: inviter });
            io.to(`user_${inviter.id}`).emit('contact_request_accepted', { contact: newUser, requestId: reqId });
            io.to(`user_${userId}`).emit('contact_request_accepted', { contact: inviter, requestId: reqId });

            // 4. Web Push Notification to the inviter
            pushService.sendNotificationToUser(inviter.id, {
              title: 'Nouveau contact ajouté !',
              body: `${newUser.display_name || newUser.username} (@${newUser.username}) a rejoint vos contacts via votre lien d'invitation.`,
              icon: '/img/logos_notif.png',
              badge: '/img/badge-72.png',
              data: { url: `/?contact=${userId}`, contactId: userId }
            }).catch(e => console.error('[-] Push error for invite register autoAccepted:', e));
          } else {
            // Unverified/manual ?invite=username -> send standard contact request requiring inviter's approval
            const result = await db.createContactRequest(userId, inviter.id);
            io.to(`user_${inviter.id}`).emit('new_contact_request', {
              requestId: result.requestId,
              sender: {
                id: newUser.id,
                username: newUser.username,
                displayName: newUser.display_name,
                role: newUser.role
              }
            });
            pushService.sendNotificationToUser(inviter.id, {
              title: 'Nouvelle demande de contact',
              body: `${newUser.display_name || newUser.username} (@${newUser.username}) souhaite vous ajouter à ses contacts.`,
              icon: '/img/logos_notif.png',
              badge: '/img/badge-72.png',
              data: {
                url: '/?openRequests=true',
                openRequests: true,
                type: 'contact_request',
                senderId: newUser.id
              }
            }).catch(e => console.error('[-] Push error for unverified invite register request:', e));
          }
        }
      } catch (inviteErr) {
        console.error('[-] Error linking invite on register:', inviteErr);
      }
    }

    const token = generateToken(newUser);
    const isHttps = process.env.NODE_ENV === 'production' || req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie('digicom_token', token, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60 * 1000
    });

    res.json({
      success: true,
      user: {
        id: newUser.id,
        username: newUser.username,
        displayName: newUser.display_name,
        avatarUrl: newUser.avatar_url,
        avatar_url: newUser.avatar_url,
        role: newUser.role,
        hasRecoveryPin: true,
        hasBackupKey: true,
        inviteCode: generateUserInviteCode(newUser)
      },
      backupKey: plainBackupKey,
      backupKeyDownloadToken: createBackupKeyDownloadToken(newUser.username, plainBackupKey),
      token
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3c. Password Recovery & PIN Endpoints (Option 1 + Option 3)
// ==========================================

// Check username status (does user exist, do they have PIN/Backup Key or Trusted Contacts)
app.post('/api/auth/forgot-check', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    if (isRateLimited(`forgot_chk_${clientIp}`, 15, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de requêtes. Veuillez patienter un moment.' });
    }
    const { username } = req.body || {};
    if (!username || typeof username !== 'string') {
      return res.status(400).json({ error: 'Identifiant requis.' });
    }
    const cleanUsername = username.toLowerCase().trim().replace(/^@+/, '');
    const user = await db.getUserByUsername(cleanUsername);
    if (!user) {
      return res.status(404).json({ error: 'Aucun compte trouvé avec cet identifiant.' });
    }
    const contactsCount = await db.getUserContactsCount(user.id);
    res.json({
      success: true,
      username: user.username,
      displayName: user.display_name,
      hasRecoveryPin: !!user.recovery_pin_hash,
      hasBackupKey: !!user.backup_key_hash,
      contactsCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Self-service reset using user's Recovery PIN OR Sovereign Backup Key (DIGI-XXXX-XXXX)
app.post('/api/auth/reset-with-pin', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const { username, pin, newPassword } = req.body || {};
    if (!username || !pin || !newPassword) {
      return res.status(400).json({ error: 'Tous les champs sont obligatoires.' });
    }
    const cleanUsername = username.toLowerCase().trim().replace(/^@+/, '');
    if (isRateLimited(`reset_pin_ip_${clientIp}`, 8, 15 * 60 * 1000) ||
      isRateLimited(`reset_pin_usr_${cleanUsername}`, 5, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de tentatives. Veuillez patienter 15 minutes.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
    }
    const user = await db.getUserByUsername(cleanUsername);
    if (!user) {
      return res.status(404).json({ error: 'Compte introuvable.' });
    }
    if (!user.recovery_pin_hash && !user.backup_key_hash) {
      return res.status(400).json({ error: 'Ce compte n\'a pas encore de code PIN ni de clé de secours configurés. Utilisez un contact de confiance.' });
    }

    const rawSecret = String(pin).trim();
    let verifiedMethod = null;

    if (user.recovery_pin_hash && /^[0-9]{4,8}$/.test(rawSecret)) {
      const pinMatch = await bcrypt.compare(rawSecret, user.recovery_pin_hash);
      if (pinMatch) verifiedMethod = 'PIN';
    }

    if (!verifiedMethod && user.backup_key_hash) {
      const normalizedKey = normalizeBackupKeyInput(rawSecret);
      if (normalizedKey.length >= 8) {
        const keyMatch = await bcrypt.compare(normalizedKey, user.backup_key_hash);
        if (keyMatch) verifiedMethod = 'BACKUP_KEY';
      }
    }

    if (!verifiedMethod) {
      return res.status(401).json({ error: 'Code PIN ou Clé de secours incorrect.' });
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    await db.updateUserPassword(user.id, newPasswordHash);
    console.log(`[+] Mot de passe réinitialisé via ${verifiedMethod} pour: @${user.username}`);
    res.json({
      success: true,
      message: 'Mot de passe réinitialisé avec succès ! Vous pouvez maintenant vous connecter.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Option 3: Request a 6-digit unlock code delivered automatically to a Confirmed Trusted Contact on DigiCom
app.post('/api/auth/request-trusted-code', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const { username, contactUsername } = req.body || {};
    if (!username || !contactUsername) {
      return res.status(400).json({ error: 'Veuillez renseigner votre identifiant et le @pseudo d\'un de vos contacts DigiCom.' });
    }
    const cleanUsername = String(username).toLowerCase().trim().replace(/^@+/, '');
    const cleanContactUsername = String(contactUsername).toLowerCase().trim().replace(/^@+/, '');

    if (isRateLimited(`req_trusted_ip_${clientIp}`, 6, 15 * 60 * 1000) ||
      isRateLimited(`req_trusted_usr_${cleanUsername}`, 4, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de demandes d\'envoi de code. Veuillez patienter 15 minutes.' });
    }

    const user = await db.getUserByUsername(cleanUsername);
    if (!user) {
      return res.status(404).json({ error: 'Compte introuvable.' });
    }

    const contact = await db.getUserByUsername(cleanContactUsername);
    if (!contact || contact.id === user.id) {
      return res.status(400).json({
        error: 'Cet identifiant ne figure pas dans vos contacts confirmés sur DigiCom. Vérifiez le @pseudo exact d\'un ami avec qui vous discutez déjà.'
      });
    }

    const isMutualContact = await db.areUsersContacts(user.id, contact.id);
    if (!isMutualContact) {
      return res.status(400).json({
        error: 'Cet utilisateur ne fait pas partie de vos contacts acceptés sur DigiCom. Choisissez un ami déjà présent dans votre liste de discussions.'
      });
    }

    const plainCode = String(crypto.randomInt(100000, 1000000));
    const codeHash = await bcrypt.hash(plainCode, 10);
    const expiresAt = Date.now() + 15 * 60 * 1000;

    await db.createApprovedTrustedResetCode(user.id, user.username, codeHash, expiresAt);

    const senderLabel = user.display_name || user.username;
    const friendLabel = contact.display_name || `@${contact.username}`;
    const recoveryMsg = `🔐 Récupération de compte DigiCom\n\nBonjour ${friendLabel}, j'ai oublié mes accès (@${user.username}) et je t'ai désigné comme contact de confiance.\n\n⚠️ Si c'est bien moi qui te demande ce code en dehors de DigiCom, transmets-moi ces 6 chiffres (valables 15 min) :\n👉 ${plainCode}\n\n(Si tu n'es pas à l'origine de cet échange avec moi, ignore simplement ce message.)`;

    const delivery = await processAndDeliverPrivateMessage(user.id, senderLabel, {
      receiverId: contact.id,
      content: recoveryMsg
    });

    if (delivery && delivery.error) {
      return res.status(500).json({ error: 'Impossible d\'acheminer le message vers ce contact pour le moment.' });
    }

    console.log(`[+] Code de récupération envoyé via Contact de confiance (@${contact.username}) pour: @${user.username}`);
    res.json({
      success: true,
      message: `Code à 6 chiffres envoyé dans votre discussion DigiCom avec @${contact.username} ! Demandez-lui ce code (valable 15 min) et saisissez-le ci-dessous.`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Legacy endpoint kept pointing to clear instructions if an older cached client calls it
app.post('/api/auth/request-temp-code', async (req, res) => {
  return res.status(400).json({
    error: 'Veuillez rafraîchir l\'application et indiquer le @pseudo d\'un de vos contacts de confiance DigiCom pour recevoir votre code à 6 chiffres.'
  });
});

// Reset password with 6-digit Trusted Contact code (or Admin emergency code)
app.post('/api/auth/reset-with-temp-code', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const { username, tempCode, newPassword, newPin } = req.body || {};
    if (!username || !tempCode || !newPassword || !newPin) {
      return res.status(400).json({ error: 'Veuillez remplir tous les champs (code à 6 chiffres, nouveau mot de passe et nouveau code PIN).' });
    }
    const cleanUsername = username.toLowerCase().trim().replace(/^@+/, '');
    if (isRateLimited(`reset_tmp_ip_${clientIp}`, 8, 15 * 60 * 1000) ||
      isRateLimited(`reset_tmp_usr_${cleanUsername}`, 5, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de tentatives avec un code temporaire. Veuillez patienter 15 minutes.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Le nouveau mot de passe doit contenir au moins 8 caractères.' });
    }
    const cleanPin = String(newPin).trim();
    if (!/^[0-9]{4,8}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'Le code PIN de secours doit comporter entre 4 et 8 chiffres.' });
    }

    const user = await db.getUserByUsername(cleanUsername);
    if (!user) return res.status(404).json({ error: 'Compte introuvable.' });

    const activeReq = await db.getApprovedResetRequestByUsername(cleanUsername);
    if (!activeReq) {
      return res.status(400).json({ error: 'Aucun code actif trouvé pour ce compte ou le code a expiré (15 min). Renvoyez un nouveau code à votre contact de confiance.' });
    }

    const match = await bcrypt.compare(String(tempCode).trim(), activeReq.temp_code_hash);
    if (!match) {
      return res.status(401).json({ error: 'Code à 6 chiffres incorrect.' });
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    const newPinHash = await bcrypt.hash(cleanPin, 10);
    const plainBackupKey = generateBackupKey();
    const backupKeyHash = await bcrypt.hash(normalizeBackupKeyInput(plainBackupKey), 10);

    await db.updateUserPassword(user.id, newPasswordHash);
    await db.setUserRecoveryPin(user.id, newPinHash);
    await db.setUserBackupKey(user.id, backupKeyHash);
    await db.markResetRequestUsed(activeReq.id);

    console.log(`[+] Compte réinitialisé via code à 6 chiffres (Contact de confiance) pour: @${user.username}`);
    res.json({
      success: true,
      backupKey: plainBackupKey,
      backupKeyDownloadToken: createBackupKeyDownloadToken(user.username, plainBackupKey),
      message: 'Compte débloqué avec succès ! Votre nouveau mot de passe, votre PIN et une nouvelle Clé de secours sont actifs.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Set or update recovery PIN (and generate a fresh Backup Key) for authenticated logged-in user
app.post('/api/auth/set-pin', authenticateToken, async (req, res) => {
  try {
    const { pin, currentPassword } = req.body || {};
    if (!pin) return res.status(400).json({ error: 'Code PIN requis.' });
    const cleanPin = String(pin).trim();
    if (!/^[0-9]{4,8}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'Le code PIN doit comporter entre 4 et 8 chiffres.' });
    }

    const user = await db.getUserByUsername(req.user.username);
    if (!user) return res.status(404).json({ error: 'Compte introuvable.' });

    // If user already had a PIN, require current password confirmation
    if (user.recovery_pin_hash) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Veuillez saisir votre mot de passe actuel pour modifier votre PIN.' });
      }
      const passMatch = await bcrypt.compare(currentPassword, user.password_hash);
      if (!passMatch) {
        return res.status(401).json({ error: 'Mot de passe actuel incorrect.' });
      }
    }

    const pinHash = await bcrypt.hash(cleanPin, 10);
    const plainBackupKey = generateBackupKey();
    const backupKeyHash = await bcrypt.hash(normalizeBackupKeyInput(plainBackupKey), 10);

    await db.setUserRecoveryPin(user.id, pinHash);
    await db.setUserBackupKey(user.id, backupKeyHash);

    res.json({
      success: true,
      backupKey: plainBackupKey,
      backupKeyDownloadToken: createBackupKeyDownloadToken(user.username, plainBackupKey),
      hasBackupKey: true,
      message: 'Code PIN et nouvelle Clé de secours enregistrés avec succès !'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Push Privacy (Mode Discret) Preferences
app.get('/api/user/push-privacy', authenticateToken, async (req, res) => {
  try {
    const hidePushContent = await db.getUserPushPrivacy(req.user.id);
    res.json({ success: true, hidePushContent });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/user/push-privacy', authenticateToken, async (req, res) => {
  try {
    const { hidePushContent } = req.body || {};
    await db.setUserPushPrivacy(req.user.id, Boolean(hidePushContent));
    res.json({ success: true, hidePushContent: Boolean(hidePushContent) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- TARGETED CHAT LOCK (PER-CONVERSATION 4-DIGIT PIN) ----------------
app.get('/api/user/chat-locks', authenticateToken, async (req, res) => {
  try {
    const [pinHash, lockedChats] = await Promise.all([
      db.getUserChatLockPinHash(req.user.id),
      db.getLockedChatsForUser(req.user.id)
    ]);
    res.json({
      success: true,
      hasPin: Boolean(pinHash),
      lockedChats
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/chat-locks/pin', authenticateToken, async (req, res) => {
  try {
    const { pin, currentPin, accountPassword } = req.body || {};
    const cleanPin = String(pin || '').trim();
    if (!/^[0-9]{4}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'Le code PIN doit comporter exactement 4 chiffres.' });
    }

    const user = await db.getUserByUsername(req.user.username);
    if (!user) return res.status(404).json({ error: 'Compte introuvable.' });

    const existingPinHash = await db.getUserChatLockPinHash(req.user.id);
    if (existingPinHash) {
      let authorized = false;
      if (currentPin && /^[0-9]{4}$/.test(String(currentPin).trim())) {
        authorized = await bcrypt.compare(String(currentPin).trim(), existingPinHash);
      }
      if (!authorized && accountPassword) {
        authorized = await bcrypt.compare(String(accountPassword), user.password_hash);
      }
      if (!authorized) {
        return res.status(400).json({ success: false, invalidPin: true, error: 'Code PIN actuel ou mot de passe du compte incorrect.' });
      }
    }

    const newPinHash = await bcrypt.hash(cleanPin, 10);
    await db.setUserChatLockPinHash(req.user.id, newPinHash);

    res.json({
      success: true,
      hasPin: true,
      message: 'Code PIN de verrouillage enregistré.'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/chat-locks/verify', authenticateToken, async (req, res) => {
  try {
    const { pin, accountPassword } = req.body || {};
    const existingPinHash = await db.getUserChatLockPinHash(req.user.id);

    if (pin && /^[0-9]{4}$/.test(String(pin).trim()) && existingPinHash) {
      const ok = await bcrypt.compare(String(pin).trim(), existingPinHash);
      if (ok) return res.json({ success: true });
      return res.status(400).json({ success: false, invalidPin: true, error: 'Code PIN incorrect.' });
    }

    if (accountPassword) {
      const user = await db.getUserByUsername(req.user.username);
      if (!user) return res.status(404).json({ error: 'Compte introuvable.' });
      const ok = await bcrypt.compare(String(accountPassword), user.password_hash);
      if (ok) return res.json({ success: true });
      return res.status(400).json({ success: false, invalidPin: true, error: 'Mot de passe du compte incorrect.' });
    }

    return res.status(400).json({ error: 'Code PIN requis.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/user/chat-locks/toggle', authenticateToken, async (req, res) => {
  try {
    const { channelType, targetId, locked, pin, accountPassword } = req.body || {};
    const ctype = channelType === 'salon' ? 'salon' : 'direct';
    const tid = String(targetId || '').trim();
    if (!tid) return res.status(400).json({ error: 'Identifiant de discussion manquant.' });

    const existingPinHash = await db.getUserChatLockPinHash(req.user.id);
    if (!existingPinHash) {
      return res.status(400).json({ error: 'Veuillez d\'abord définir un code PIN à 4 chiffres.', needsPinSetup: true });
    }

    if (Boolean(locked)) {
      await db.lockChatForUser(req.user.id, ctype, tid);
    } else {
      // Removing lock permanently requires PIN or account password verification
      let authorized = false;
      if (pin && /^[0-9]{4}$/.test(String(pin).trim())) {
        authorized = await bcrypt.compare(String(pin).trim(), existingPinHash);
      }
      if (!authorized && accountPassword) {
        const user = await db.getUserByUsername(req.user.username);
        if (user) authorized = await bcrypt.compare(String(accountPassword), user.password_hash);
      }
      if (!authorized) {
        return res.status(400).json({ success: false, invalidPin: true, error: 'Code PIN incorrect.' });
      }
      await db.unlockChatForUser(req.user.id, ctype, tid);
    }

    const lockedChats = await db.getLockedChatsForUser(req.user.id);
    io.to(`user_${req.user.id}`).emit('chat_locks_updated', {
      hasPin: true,
      lockedChats
    });

    res.json({
      success: true,
      locked: Boolean(locked),
      lockedChats
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3c. Contact Management Endpoints
app.get('/api/contacts/search', authenticateToken, async (req, res) => {
  try {
    const query = req.query.q || '';
    if (!query.trim()) {
      return res.json({ users: [] });
    }
    const users = await db.searchUsers(query, req.user.id);
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/contacts/find-exact', authenticateToken, async (req, res) => {
  try {
    const { username } = req.body;
    if (!username || !username.trim()) {
      return res.status(400).json({ error: 'Nom d\'utilisateur requis' });
    }
    const cleanUsername = username.trim().replace(/^@/, '');
    const user = await db.getUserByExactUsername(cleanUsername);
    if (!user) {
      return res.status(404).json({ error: 'Aucun utilisateur trouvé avec ce @pseudo exact' });
    }
    if (user.id === req.user.id) {
      return res.status(400).json({ error: 'Il s\'agit de votre propre compte' });
    }
    const isContact = await db.areUsersContacts(req.user.id, user.id);
    const existingReq = await db.getPendingContactRequests(user.id);
    const hasPendingSent = existingReq.some(r => r.sender_id === req.user.id);
    const myIncoming = await db.getPendingContactRequests(req.user.id);
    const incomingReq = myIncoming.find(r => r.sender_id === user.id);

    res.json({
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role
      },
      isContact,
      hasPendingSent,
      incomingRequestId: incomingReq ? incomingReq.request_id : null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/contacts/request', authenticateToken, async (req, res) => {
  try {
    const { username, targetUserId } = req.body;
    let targetUser = null;
    if (targetUserId) {
      targetUser = await db.getUserById(targetUserId);
    } else if (username) {
      targetUser = await db.getUserByExactUsername(username);
    }
    if (!targetUser) {
      return res.status(404).json({ error: 'Utilisateur introuvable' });
    }
    if (targetUser.id === req.user.id) {
      return res.status(400).json({ error: 'Vous ne pouvez pas vous ajouter vous-même' });
    }

    const result = await db.createContactRequest(req.user.id, targetUser.id);
    const sender = await db.getUserById(req.user.id);

    if (result.autoAccepted) {
      io.to(`user_${req.user.id}`).emit('contact_added', { contact: targetUser });
      io.to(`user_${targetUser.id}`).emit('contact_added', { contact: sender });
      io.to(`user_${req.user.id}`).emit('contact_request_accepted', { contact: targetUser, requestId: result.requestId });
      io.to(`user_${targetUser.id}`).emit('contact_request_accepted', { contact: sender, requestId: result.requestId });

      return res.json({ success: true, autoAccepted: true, contact: targetUser });
    }

    // Emit Socket notification to receiver
    io.to(`user_${targetUser.id}`).emit('new_contact_request', {
      requestId: result.requestId,
      sender: {
        id: sender.id,
        username: sender.username,
        displayName: sender.display_name,
        role: sender.role
      }
    });

    // Send Web Push notification to receiver
    pushService.sendNotificationToUser(targetUser.id, {
      title: 'Nouvelle demande de contact',
      body: `${sender.display_name || sender.username} (@${sender.username}) souhaite vous ajouter à ses contacts.`,
      icon: '/img/logos_notif.png',
      badge: '/img/badge-72.png',
      data: {
        url: '/?openRequests=true',
        openRequests: true,
        type: 'contact_request',
        senderId: sender.id
      }
    }).catch(e => console.error('[-] Push error for contact request:', e));

    res.json({ success: true, autoAccepted: false, requestId: result.requestId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/contacts/requests/pending', authenticateToken, async (req, res) => {
  try {
    const requests = await db.getPendingContactRequests(req.user.id);
    res.json({ requests });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/contacts/requests/:id/accept', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const request = await db.acceptContactRequest(id, req.user.id);
    const sender = await db.getUserById(request.sender_id);
    const receiver = await db.getUserById(request.receiver_id);

    // Notify both users in real-time
    io.to(`user_${request.sender_id}`).emit('contact_added', { contact: receiver });
    io.to(`user_${request.receiver_id}`).emit('contact_added', { contact: sender });
    io.to(`user_${request.sender_id}`).emit('contact_request_accepted', { contact: receiver, requestId: id });
    io.to(`user_${request.receiver_id}`).emit('contact_request_accepted', { contact: sender, requestId: id });

    // Send push notification to sender that request was accepted
    pushService.sendNotificationToUser(request.sender_id, {
      title: 'Demande de contact acceptée',
      body: `Votre demande à @${receiver.username} a été acceptée.`,
      icon: '/img/logos_notif.png',
      badge: '/img/badge-72.png',
      data: { url: `/?contact=${receiver.id}` }
    }).catch(e => console.error('[-] Push error for accepted request:', e));

    res.json({ success: true, contact: sender });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/contacts/requests/:id/reject', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const request = await db.getContactRequestById(id);
    if (!request) {
      return res.status(404).json({ error: 'Demande introuvable' });
    }
    await db.rejectContactRequest(id, req.user.id);

    const sender = await db.getUserById(request.sender_id);
    const receiver = await db.getUserById(request.receiver_id);

    // Notify sender in real-time about rejection
    io.to(`user_${request.sender_id}`).emit('contact_request_rejected', {
      receiver: {
        id: receiver ? receiver.id : request.receiver_id,
        username: receiver ? receiver.username : 'contact',
        displayName: receiver ? (receiver.display_name || receiver.username) : 'contact'
      },
      requestId: id
    });

    // Send push notification to sender that request was rejected
    if (receiver) {
      pushService.sendNotificationToUser(request.sender_id, {
        title: 'Demande de contact refusée',
        body: `Votre demande à @${receiver.username} a été refusée.`,
        icon: '/img/logos_notif.png',
        badge: '/img/badge-72.png',
        data: { url: '/?tab=contacts' }
      }).catch(e => console.error('[-] Push error for rejected request:', e));
    }

    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function verifyOrConsumeInviteInput(rawInvite, targetUser, consumeForUserId = null) {
  const raw = String(rawInvite || '').trim();
  if (!targetUser || !raw) {
    return { isVerified: false, tokenStatus: 'unsigned', isSingleUse: false };
  }

  // 1. Single-use expiring token format: <username>.it_<hexToken>
  if (raw.includes('.it_')) {
    const token = raw.split('.it_')[1] ? raw.split('.it_')[1].trim() : '';
    if (!token) return { isVerified: false, tokenStatus: 'invalid', isSingleUse: true };
    const row = await db.getInviteToken(token);
    if (!row || String(row.user_id) !== String(targetUser.id)) {
      return { isVerified: false, tokenStatus: 'expired', isSingleUse: true };
    }
    if (row.used_at) {
      return { isVerified: false, tokenStatus: 'used', isSingleUse: true };
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      return { isVerified: false, tokenStatus: 'expired', isSingleUse: true };
    }
    if (consumeForUserId) {
      const consumed = await db.consumeInviteToken(token, consumeForUserId);
      if (!consumed) {
        return { isVerified: false, tokenStatus: 'used', isSingleUse: true };
      }
    }
    return { isVerified: true, tokenStatus: 'valid', isSingleUse: true };
  }

  // 2. Legacy / QR signed format: <username>.ik_<sig>
  if (raw.includes('.ik_')) {
    const { isVerified } = parseAndVerifyInviteInput(raw, targetUser);
    return { isVerified, tokenStatus: isVerified ? 'valid' : 'invalid', isSingleUse: false };
  }

  return { isVerified: false, tokenStatus: 'unsigned', isSingleUse: false };
}

app.post('/api/contacts/invite-token', authenticateToken, async (req, res) => {
  try {
    const user = await db.getUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable' });
    const { token, expiresAt } = await db.createInviteToken(user.id, 48);
    const cleanUser = String(user.username || '').trim().replace(/^@+/, '');
    res.json({
      success: true,
      inviteCode: `${cleanUser}.it_${token}`,
      expiresAt
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/contacts/invite-info/:username', authenticateToken, async (req, res) => {
  try {
    const rawParam = String(req.params.username || '').trim();
    const cleanUsername = rawParam.replace(/^@+/, '').split('.ik_')[0].toLowerCase();
    const cleanUsername = rawParam.replace(/^@+/, '').split(/\.i[kt]_/)[0].toLowerCase();
    const user = await db.getUserByExactUsername(cleanUsername) || await db.getUserByUsername(cleanUsername);
    if (!user) {
      return res.status(404).json({ error: 'Utilisateur introuvable' });
    }
    const isContact = await db.areUsersContacts(req.user.id, user.id);
    const { isVerified } = parseAndVerifyInviteInput(rawParam, user);
    const { isVerified, tokenStatus, isSingleUse } = await verifyOrConsumeInviteInput(rawParam, user, null);
    res.json({
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        role: user.role
      },
      isContact,
      isVerifiedInvite: isVerified
      isVerifiedInvite: isVerified,
      tokenStatus,
      isSingleUse
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/contacts/add', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé aux administrateurs' });
    }
    const { contactId } = req.body;
    if (!contactId) return res.status(400).json({ error: 'ID contact requis' });

    const targetUser = await db.getUserById(contactId);
    if (!targetUser) return res.status(404).json({ error: 'Utilisateur introuvable' });

    await db.addContact(req.user.id, contactId);

    // Notify both users via Socket.io
    io.to(`user_${req.user.id}`).emit('contact_added', { contact: targetUser });
    const currentUser = await db.getUserById(req.user.id);
    io.to(`user_${contactId}`).emit('contact_added', { contact: currentUser });

    res.json({ success: true, contact: targetUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/contacts/accept-invite', authenticateToken, async (req, res) => {
  try {
    const { username } = req.body;
    if (!username) return res.status(400).json({ error: 'Nom d\'utilisateur requis' });

    const rawInput = String(username).trim();
    const cleanUsername = rawInput.replace(/^@+/, '').split('.ik_')[0].toLowerCase();
    const cleanUsername = rawInput.replace(/^@+/, '').split(/\.i[kt]_/)[0].toLowerCase();
    const targetUser = await db.getUserByUsername(cleanUsername);
    if (!targetUser) return res.status(404).json({ error: 'Utilisateur introuvable' });

    if (targetUser.id === req.user.id) {
      return res.json({ success: true, contact: targetUser });
    }

    const isAlready = await db.areUsersContacts(req.user.id, targetUser.id);
    if (isAlready) {
      return res.json({ success: true, isContact: true, contact: targetUser });
      return res.json({ success: true, isContact: true, autoAccepted: true, contact: targetUser });
    }

    const sender = await db.getUserById(req.user.id);
    const { isVerified } = parseAndVerifyInviteInput(rawInput, targetUser);
    const { isVerified, tokenStatus } = await verifyOrConsumeInviteInput(rawInput, targetUser, req.user.id);

    if (!isVerified) {
      // Unverified manual ?invite=username -> create a standard pending contact request
      const result = await db.createContactRequest(req.user.id, targetUser.id);
      if (result.autoAccepted) {
        io.to(`user_${req.user.id}`).emit('contact_added', { contact: targetUser });
        io.to(`user_${targetUser.id}`).emit('contact_added', { contact: sender });
        io.to(`user_${req.user.id}`).emit('contact_request_accepted', { contact: targetUser, requestId: result.requestId });
        io.to(`user_${targetUser.id}`).emit('contact_request_accepted', { contact: sender, requestId: result.requestId });
        return res.json({ success: true, autoAccepted: true, contact: targetUser });
      }

      io.to(`user_${targetUser.id}`).emit('new_contact_request', {
        requestId: result.requestId,
        sender: {
          id: sender.id,
          username: sender.username,
          displayName: sender.display_name,
          role: sender.role
        }
      });

      pushService.sendNotificationToUser(targetUser.id, {
        title: 'Nouvelle demande de contact',
        body: `${sender.display_name || sender.username} (@${sender.username}) souhaite vous ajouter à ses contacts.`,
        icon: '/img/logos_notif.png',
        badge: '/img/badge-72.png',
        data: {
          url: '/?openRequests=true',
          openRequests: true,
          type: 'contact_request',
          senderId: sender.id
        }
      }).catch(e => console.error('[-] Push error for contact request:', e));

      return res.json({ success: true, autoAccepted: false, requestId: result.requestId });
    }

    // Direct mutual connection: targetUser shared their signed invite link, and req.user accepted it
    await db.addContact(req.user.id, targetUser.id);

    const reqId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.run(
      `INSERT INTO contact_requests (id, sender_id, receiver_id, status, created_at) VALUES (?, ?, ?, 'accepted', ?)`,
      [reqId, targetUser.id, req.user.id, new Date().toISOString()]
    ).catch(() => { });

    io.to(`user_${req.user.id}`).emit('contact_added', { contact: targetUser });
    io.to(`user_${targetUser.id}`).emit('contact_added', { contact: sender });
    io.to(`user_${req.user.id}`).emit('contact_request_accepted', { contact: targetUser, requestId: reqId });
    io.to(`user_${targetUser.id}`).emit('contact_request_accepted', { contact: sender, requestId: reqId });

    pushService.sendNotificationToUser(targetUser.id, {
      title: 'Nouveau contact ajouté !',
      body: `${sender.display_name || sender.username} (@${sender.username}) a rejoint vos contacts via votre lien d'invitation.`,
      icon: '/img/logos_notif.png',
      badge: '/img/badge-72.png',
      data: { url: `/?contact=${req.user.id}`, contactId: req.user.id }
    }).catch(e => console.error('[-] Push error for auto-accepted invite:', e));

    return res.json({ success: true, autoAccepted: true, contact: targetUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/contacts/:contactId', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.params;
    await db.removeContact(req.user.id, contactId);
    io.to(`user_${req.user.id}`).emit('contact_removed', { contactId });
    io.to(`user_${contactId}`).emit('contact_removed', { contactId: req.user.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3d. Salons (Confidential Group Workspaces) Endpoints
app.get('/api/salons', authenticateToken, async (req, res) => {
  try {
    const salons = await db.getSalonsForUser(req.user.id);
    res.json({ salons });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/create', authenticateToken, async (req, res) => {
  try {
    const { name, description, icon, memberIds = [] } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Le nom du Salon est obligatoire' });
    }
    // Sovereign Rule: Only mutual contacts can be added to a salon (unless admin)
    let safeMemberIds = Array.isArray(memberIds) ? memberIds : [];
    if (req.user.role !== 'admin') {
      const filtered = [];
      for (const mid of safeMemberIds) {
        if (mid && String(mid) !== String(req.user.id)) {
          const isContact = await db.areUsersContacts(req.user.id, mid);
          if (isContact) filtered.push(mid);
        }
      }
      safeMemberIds = filtered;
    }

    const salonId = 'salon_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const salon = await db.createSalon({
      id: salonId,
      name: name.trim(),
      description: description ? description.trim() : '',
      icon: icon || '🛡️',
      created_by: req.user.id,
      memberIds: safeMemberIds
    });

    // Fetch members to send notifications & socket events
    const members = await db.getSalonMembers(salonId);
    const formattedSalonName = '#' + (salon.name || '').replace(/^#+/, '');

    members.forEach(m => {
      io.to(`user_${m.id}`).emit('salon_created', { salon });

      // Auto-join active connected sockets to this salon room
      if (onlineUsers.has(m.id)) {
        const userSockets = onlineUsers.get(m.id);
        userSockets.forEach(sockId => {
          const s = io.sockets.sockets.get(sockId);
          if (s) s.join(`salon_${salonId}`);
        });
      }

      // Web Push for invited members (except creator)
      if (m.id !== req.user.id) {
        pushService.sendNotificationToUser(m.id, {
          title: `Nouveau Salon : ${formattedSalonName}`,
          body: `${req.user.displayName || req.user.username} vous a ajouté au Salon "${formattedSalonName}".`,
          icon: '/img/logos_notif.png',
          badge: '/img/badge-72.png',
          data: { url: `/?salon=${salonId}`, channel: 'salon', salonId: salonId }
        }).catch(e => console.error('[-] Push error for salon creation:', e));
      }
    });

    res.json({ success: true, salon });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/salons/:id/messages', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { limit, before } = req.query;
    const isMember = await db.getSalonMembers(id);
    if (!isMember.some(m => m.id === req.user.id) && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès non autorisé à ce Salon' });
    }
    await db.markSalonMessagesAsRead(id, req.user.id);
    io.to(`salon_${id}`).emit('salon_messages_read', {
      salonId: id,
      readerId: req.user.id,
      readerName: req.user.displayName || req.user.username
    });
    if (!before) {
      syncUserReadAndDismiss(req.user.id, { salonId: id });
    }
    const messages = await db.getSalonMessages(id, limit || 20, before || null);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/salons/:id/messages/:messageId/readers', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id, messageId } = req.params;
    const readers = await db.getSalonMessageReaders(id, messageId);
    res.json({ readers: readers || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/salons/:id/members', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const members = await db.getSalonMembers(id);
    res.json({ members });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/salons/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, icon } = req.body;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Seul le créateur ou l\'administrateur peut modifier ce Salon' });
    }

    let updatedSalon = null;
    if (name && name.trim()) {
      const cleanName = name.trim().replace(/^#+/, '');
      updatedSalon = await db.updateSalonInfo(id, {
        name: cleanName,
        description: description !== undefined ? description.trim() : '',
        icon: icon || '🛡️'
      });
    }

    const formattedSalonName = '#' + (updatedSalon ? updatedSalon.name : (name || '')).replace(/^#+/, '');
    io.to(`salon_${id}`).emit('salon_updated', {
      salonId: id,
      salon: updatedSalon,
      name: updatedSalon ? updatedSalon.name : name,
      formattedName: formattedSalonName,
      description: updatedSalon ? updatedSalon.description : description
    });

    res.json({ success: true, salon: updatedSalon });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add new members to existing salon
app.post('/api/salons/:id/members/add', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { memberIds = [] } = req.body;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Seul le créateur ou l\'administrateur peut ajouter des membres' });
    }

    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });
    const formattedSalonName = '#' + (salon.name || '').replace(/^#+/, '');

    // Sovereign Rule: Only mutual contacts can be added to an existing salon (unless admin)
    let safeMemberIds = Array.isArray(memberIds) ? memberIds : [];
    if (req.user.role !== 'admin') {
      const filtered = [];
      for (const uid of safeMemberIds) {
        if (uid && String(uid) !== String(req.user.id)) {
          const isContact = await db.areUsersContacts(req.user.id, uid);
          if (isContact) filtered.push(uid);
        }
      }
      safeMemberIds = filtered;
    }

    const currentMembers = await db.getSalonMembers(id);
    const currentIds = currentMembers.map(m => m.id);

    for (const uid of safeMemberIds) {
      if (!currentIds.includes(uid)) {
        await db.addSalonMember(id, uid, 'member');
        io.to(`user_${uid}`).emit('salon_invited', { salonId: id, salon });

        if (onlineUsers.has(uid)) {
          const userSockets = onlineUsers.get(uid);
          userSockets.forEach(sockId => {
            const s = io.sockets.sockets.get(sockId);
            if (s) s.join(`salon_${id}`);
          });
        }

        pushService.sendNotificationToUser(uid, {
          title: `Ajouté au Salon : ${formattedSalonName}`,
          body: `${req.user.displayName || req.user.username} vous a ajouté au Salon "${formattedSalonName}".`,
          icon: '/img/logos_notif.png',
          badge: '/img/badge-72.png',
          data: { url: `/?salon=${id}`, channel: 'salon', salonId: id }
        }).catch(e => console.error('[-] Push error:', e));
      }
    }

    io.to(`salon_${id}`).emit('salon_updated', { salonId: id });
    const members = await db.getSalonMembers(id);
    res.json({ success: true, members });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update member role (Promote / Demote Co-Admin - Creator only)
app.put('/api/salons/:id/members/:userId/role', authenticateToken, async (req, res) => {
  try {
    const { id, userId } = req.params;
    const { role } = req.body; // 'admin' or 'member'

    if (role !== 'admin' && role !== 'member') {
      return res.status(400).json({ error: 'Rôle invalide' });
    }

    const isCreator = await db.isSalonCreator(id, req.user.id);
    if (!isCreator) {
      return res.status(403).json({ error: 'Seul le créateur du salon peut nommer ou rétrograder des administrateurs.' });
    }

    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });
    if (salon.created_by === userId) {
      return res.status(400).json({ error: 'Le rôle du créateur ne peut pas être modifié.' });
    }

    if (role === 'admin') {
      const currentMembers = await db.getSalonMembers(id);
      const currentAdmins = currentMembers.filter(m => m.salon_role === 'admin');
      if (currentAdmins.length >= 3) {
        return res.status(400).json({ error: 'Vous avez déjà atteint la limite de 3 administrateurs délégués.' });
      }
    }

    await db.updateSalonMemberRole(id, userId, role);

    io.to(`salon_${id}`).emit('salon_updated', { salonId: id });
    const members = await db.getSalonMembers(id);
    res.json({ success: true, role, members });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Remove a member from the salon (Creator, Co-admin or Self-Leave)
app.delete('/api/salons/:id/members/:userId', authenticateToken, async (req, res) => {
  try {
    const { id, userId } = req.params;
    const isSelf = String(req.user.id) === String(userId);
    const isCreator = await db.isSalonCreator(id, req.user.id);
    const isAdmin = await db.isSalonAdmin(id, req.user.id);

    if (!isSelf && !isCreator && !isAdmin) {
      return res.status(403).json({ error: 'Action non autorisée.' });
    }

    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });
    if (salon.created_by === userId) {
      return res.status(400).json({ error: 'Le créateur du Salon ne peut pas être retiré' });
    }

    await db.removeSalonMember(id, userId);

    // Notify removed user
    io.to(`user_${userId}`).emit('salon_deleted', { salonId: id });

    // Remove user socket(s) from salon room
    if (onlineUsers.has(userId)) {
      const userSockets = onlineUsers.get(userId);
      userSockets.forEach(sockId => {
        const s = io.sockets.sockets.get(sockId);
        if (s) s.leave(`salon_${id}`);
      });
    }

    io.to(`salon_${id}`).emit('salon_updated', { salonId: id });
    const members = await db.getSalonMembers(id);
    res.json({ success: true, members, isSelf });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Block/Unblock a member in the salon (Creator only)
app.post('/api/salons/:id/members/:userId/block', authenticateToken, async (req, res) => {
  try {
    const { id, userId } = req.params;
    const { blocked } = req.body;
    const isCreator = await db.isSalonCreator(id, req.user.id);
    if (!isCreator) {
      return res.status(403).json({ error: 'Seul le créateur du salon peut bloquer des membres.' });
    }

    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });
    if (salon.created_by === userId) {
      return res.status(400).json({ error: 'Impossible de bloquer le créateur du Salon' });
    }

    const isBlocked = Boolean(blocked);
    await db.blockSalonMember(id, userId, isBlocked ? 1 : 0);

    io.to(`user_${userId}`).emit('salon_member_blocked_status', { salonId: id, isBlocked });
    io.to(`salon_${id}`).emit('salon_updated', { salonId: id });

    const members = await db.getSalonMembers(id);
    res.json({ success: true, is_blocked: isBlocked ? 1 : 0, members });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/salons/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const isCreator = await db.isSalonCreator(id, req.user.id);
    if (!isCreator) {
      return res.status(403).json({ error: 'Seul le créateur du salon peut supprimer définitivement ce Salon.' });
    }
    const members = await db.getSalonMembers(id);
    await db.deleteSalon(id);

    members.forEach(m => {
      io.to(`user_${m.id}`).emit('salon_deleted', { salonId: id });
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// === Salon 6 Collaborative Modules REST Endpoints ===

// 1. Tâches (Tasks & Kanban)
app.get('/api/salons/:id/tasks', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const tasks = await db.getSalonTasks(req.params.id);
    res.json({ tasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/tasks', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, assignedTo, dueDate } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Le titre de la tâche est requis' });

    const taskId = 'task_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createSalonTask({
      id: taskId,
      salonId: id,
      title: title.trim(),
      description: description ? description.trim() : '',
      assignedTo: assignedTo || null,
      dueDate: dueDate || null,
      createdBy: req.user.id
    });

    // Broadcast task update to connected sockets
    const tasks = await db.getSalonTasks(id);
    io.to(`salon_${id}`).emit('salon_task_updated', { salonId: id, tasks });

    // Send an automatic system announcement message in the salon chat feed
    try {
      const assignedUser = assignedTo ? await db.getUserById(assignedTo) : null;
      const assignedName = assignedUser ? (assignedUser.display_name || assignedUser.username) : 'Toute l\'équipe';
      const creatorName = req.user.displayName || req.user.username;

      const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const annRecord = {
        id: annMsgId,
        channelType: 'salon',
        senderId: req.user.id,
        senderName: 'Système Salon',
        receiverId: id,
        content: JSON.stringify({
          type: 'task_announcement',
          isTaskAnnouncement: true,
          action: 'created',
          taskId: taskId,
          status: 'todo',
          statusLabel: 'À faire',
          title: title.trim(),
          creatorName: creatorName,
          assignedName: assignedName,
          dueDate: dueDate || null,
          text: `Nouvelle Tâche : ${title.trim()} (Assignée à : ${assignedName})`
        }),
        contextData: null,
        is_read: 0,
        timestamp: new Date().toISOString()
      };

      await db.saveMessage(annRecord);
      io.to(`salon_${id}`).emit('new_salon_message', annRecord);

      // Web Push notification to all members of the salon
      const members = await db.getSalonMembers(id);
      const salonObj = await db.getSalonById(id);
      const salonName = salonObj ? salonObj.name : 'Salon';

      members.forEach(m => {
        if (m.id !== req.user.id) {
          const isAssigned = (m.id === assignedTo);
          pushService.sendNotificationToUser(m.id, {
            title: isAssigned ? `Tâche assignée dans #${salonName}` : `Nouvelle Tâche dans #${salonName}`,
            body: isAssigned ? `${creatorName} vous a assigné la tâche : "${title.trim()}"` : `${creatorName} a créé la tâche : "${title.trim()}" (Assignée à: ${assignedName})`,
            icon: '/img/logos_notif.png',
            tag: `salon-${id}-task-${taskId}`,
            data: { url: `/?salon=${id}`, channel: 'salon', salonId: id, taskId: taskId }
          }).catch(e => console.error('[-] Push error for task:', e));
        }
      });
    } catch (e) {
      console.error('[-] Task announcement error:', e);
    }

    res.json({ success: true, taskId, tasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/salons/:id/tasks/:taskId', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id, taskId } = req.params;
    const { status } = req.body;
    const existingTasks = await db.getSalonTasks(id);
    const existingTask = existingTasks.find(t => t.id === taskId);
    if (!existingTask) {
      return res.status(404).json({ error: 'Tâche introuvable.' });
    }
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    const isCreator = String(existingTask.created_by) === String(req.user.id);
    const isAssigned = !existingTask.assigned_to || String(existingTask.assigned_to) === String(req.user.id);
    if (!isAdmin && !isCreator && !isAssigned) {
      return res.status(403).json({ error: 'Seul le membre assigné ou un administrateur peut modifier le statut de cette tâche.' });
    }
    await db.updateSalonTaskStatus(taskId, status);

    const tasks = await db.getSalonTasks(id);
    io.to(`salon_${id}`).emit('salon_task_updated', { salonId: id, tasks });

    // Status change notification
    const statusLabels = { todo: 'À faire', in_progress: 'En cours', done: 'Terminé' };
    const task = tasks.find(t => t.id === taskId);
    if (task) {
      const changerName = req.user.displayName || req.user.username;
      const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const annRecord = {
        id: annMsgId,
        channelType: 'salon',
        senderId: req.user.id,
        senderName: 'Système Salon',
        receiverId: id,
        content: JSON.stringify({
          type: 'task_announcement',
          isTaskAnnouncement: true,
          action: 'updated',
          taskId: taskId,
          status: status,
          statusLabel: statusLabels[status] || status,
          title: task.title,
          changerName: changerName,
          text: `Statut de la tâche "${task.title}" changé à ${statusLabels[status] || status} par ${changerName}`
        }),
        contextData: null,
        is_read: 0,
        timestamp: new Date().toISOString()
      };
      await db.saveMessage(annRecord);
      io.to(`salon_${id}`).emit('new_salon_message', annRecord);

      // Push notification for status change
      const members = await db.getSalonMembers(id);
      const salonObj = await db.getSalonById(id);
      const salonName = salonObj ? salonObj.name : 'Salon';
      members.forEach(m => {
        if (m.id !== req.user.id) {
          pushService.sendNotificationToUser(m.id, {
            title: `Tâche mise à jour dans #${salonName}`,
            body: `${changerName} a passé "${task.title}" à ${statusLabels[status] || status}`,
            icon: '/img/logos_notif.png',
            tag: `salon-${id}-task-${taskId}`,
            data: { url: `/?salon=${id}`, channel: 'salon', salonId: id, taskId: taskId }
          }).catch(e => console.error('[-] Push error for task status update:', e));
        }
      });
    }

    res.json({ success: true, tasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/salons/:id/tasks/:taskId', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id, taskId } = req.params;
    const existingTasks = await db.getSalonTasks(id);
    const existingTask = existingTasks.find(t => t.id === taskId);
    if (!existingTask) {
      return res.status(404).json({ error: 'Tâche introuvable.' });
    }
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    const isCreator = String(existingTask.created_by) === String(req.user.id);
    if (!isAdmin && !isCreator) {
      return res.status(403).json({ error: 'Seul un administrateur du salon ou le créateur de la tâche peut la supprimer.' });
    }
    await db.deleteSalonTask(taskId);

    const tasks = await db.getSalonTasks(id);
    io.to(`salon_${id}`).emit('salon_task_updated', { salonId: id, tasks });
    res.json({ success: true, tasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Fils (Threads / Message Threads)
app.get('/api/salons/:id/threads/:messageId', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const messages = await db.getThreadMessages(req.params.messageId);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/threads/:messageId', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id, messageId } = req.params;
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Le contenu du message est requis' });

    const threadMsgId = 'thread_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.addThreadMessage({
      id: threadMsgId,
      parentMessageId: messageId,
      salonId: id,
      senderId: req.user.id,
      senderName: req.user.displayName || req.user.username,
      content: content.trim()
    });

    const threadMessages = await db.getThreadMessages(messageId);
    io.to(`salon_${id}`).emit('salon_thread_updated', { salonId: id, parentMessageId: messageId, messages: threadMessages });
    res.json({ success: true, threadMsgId, messages: threadMessages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Annonces (Broadcast Mode Toggle)
app.put('/api/salons/:id/broadcast', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { broadcastOnly } = req.body;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) return res.status(403).json({ error: 'Seul l\'administrateur du salon peut modifier ce mode' });

    await db.setSalonBroadcastOnly(id, broadcastOnly);
    io.to(`salon_${id}`).emit('salon_updated', { salonId: id, broadcastOnly: !!broadcastOnly });
    res.json({ success: true, broadcastOnly: !!broadcastOnly });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Décisions (Decision Log)
app.get('/api/salons/:id/decisions', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const decisions = await db.getSalonDecisions(req.params.id);
    res.json({ decisions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/decisions', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, sourceMessageId, responsibleId } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Le titre de la décision est requis' });

    // Check salon admin permission (creator, co-admin, or superadmin)
    const isSalonAdmin = await db.isSalonAdmin(id, req.user.id);

    if (!isSalonAdmin) {
      return res.status(403).json({ error: 'Seuls les administrateurs du salon peuvent enregistrer une décision.' });
    }

    const decisionId = 'dec_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createSalonDecision({
      id: decisionId,
      salonId: id,
      title: title.trim(),
      description: description ? description.trim() : '',
      sourceMessageId: sourceMessageId || null,
      responsibleId: responsibleId || null,
      decidedBy: req.user.id
    });

    const decisions = await db.getSalonDecisions(id);
    io.to(`salon_${id}`).emit('salon_decision_updated', { salonId: id, decisions });

    // Emit in-chat decision announcement card & Web Push
    try {
      let responsibleName = 'Toute l\'équipe';
      if (responsibleId) {
        const ids = responsibleId.split(',').map(s => s.trim()).filter(Boolean);
        if (ids.length > 0) {
          const names = [];
          for (const rId of ids) {
            const respUser = await db.getUserById(rId);
            if (respUser) names.push(respUser.display_name || respUser.username);
          }
          if (names.length > 0) responsibleName = names.join(', ');
        }
      }
      const creatorName = req.user.displayName || req.user.username;
      const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const annRecord = {
        id: annMsgId,
        channelType: 'salon',
        senderId: req.user.id,
        senderName: creatorName,
        receiverId: id,
        content: JSON.stringify({
          type: 'decision_announcement',
          isDecisionAnnouncement: true,
          decisionId: decisionId,
          title: title.trim(),
          description: description ? description.trim() : '',
          responsibleName: responsibleName,
          creatorName: creatorName,
          createdAt: new Date().toISOString()
        }),
        contextData: null,
        is_read: 0,
        timestamp: new Date().toISOString()
      };

      await db.saveMessage(annRecord);
      io.to(`salon_${id}`).emit('new_salon_message', annRecord);

      // Web Push notification to salon members
      const members = await db.getSalonMembers(id);
      const salonObj = await db.getSalonById(id);
      const salonName = salonObj ? salonObj.name : 'Salon';
      members.forEach(m => {
        if (m.id !== req.user.id) {
          pushService.sendNotificationToUser(m.id, {
            title: `📌 Décision Actée dans #${salonName}`,
            body: `${creatorName} a enregistré la décision : "${title.trim()}" (Responsable: ${responsibleName})`,
            icon: '/img/logos_notif.png',
            data: { url: `/?salon=${id}`, channel: 'salon', salonId: id }
          }).catch(e => console.error('[-] Push error for decision:', e));
        }
      });
    } catch (e) {
      console.error('[-] Decision announcement error:', e);
    }

    res.json({ success: true, decisionId, decisions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/salons/:id/decisions/:decisionId', authenticateToken, async (req, res) => {
  try {
    const { id, decisionId } = req.params;

    // Check salon admin permission (creator, co-admin, or superadmin)
    const isSalonAdmin = await db.isSalonAdmin(id, req.user.id);

    if (!isSalonAdmin) {
      return res.status(403).json({ error: 'Seuls les administrateurs du salon peuvent supprimer une décision.' });
    }

    await db.deleteSalonDecision(decisionId);

    const decisions = await db.getSalonDecisions(id);
    io.to(`salon_${id}`).emit('salon_decision_updated', { salonId: id, decisions });
    res.json({ success: true, decisions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Caisse (Finances & Mobile Money Ledger)
app.get('/api/salons/:id/finances', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const finances = await db.getSalonFinances(req.params.id);
    res.json({ finances });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/finances/target', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Seuls les administrateurs du salon peuvent définir l\'objectif financier.' });
    }

    const { targetAmount, currency } = req.body;
    await db.setSalonFinanceTarget(id, parseFloat(targetAmount) || 0, currency || 'FCFA');

    const finances = await db.getSalonFinances(id);
    io.to(`salon_${id}`).emit('salon_finance_updated', { salonId: id, finances });
    res.json({ success: true, finances });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/finances/transactions', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Seuls les administrateurs du salon peuvent enregistrer des transactions.' });
    }

    const { type, memberId, memberName, amount, category, receiptUrl, note } = req.body;
    if (!amount || parseFloat(amount) <= 0) return res.status(400).json({ error: 'Le montant doit être supérieur à zéro' });

    const txId = 'tx_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.addSalonTransaction({
      id: txId,
      salonId: id,
      type: type === 'expense' ? 'expense' : 'contribution',
      memberId: memberId || req.user.id,
      memberName: memberName || req.user.displayName || req.user.username,
      amount: parseFloat(amount),
      category: category || 'Autre',
      receiptUrl: receiptUrl || null,
      note: note ? note.trim() : '',
      createdBy: req.user.id
    });

    const finances = await db.getSalonFinances(id);
    io.to(`salon_${id}`).emit('salon_finance_updated', { salonId: id, finances });
    res.json({ success: true, txId, finances });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/salons/:id/finances/transactions/:txId', authenticateToken, async (req, res) => {
  try {
    const { id, txId } = req.params;
    const isAdmin = await db.isSalonAdmin(id, req.user.id);
    if (!isAdmin) {
      return res.status(403).json({ error: 'Seuls les administrateurs du salon peuvent supprimer des transactions.' });
    }

    await db.deleteSalonTransaction(txId);

    const finances = await db.getSalonFinances(id);
    io.to(`salon_${id}`).emit('salon_finance_updated', { salonId: id, finances });
    res.json({ success: true, finances });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== Direct 1-on-1 Modules REST Endpoints ====================

// 1. Micro-Contrat (Direct Contracts)
app.get('/api/direct/contracts', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.query;
    if (!contactId) return res.status(400).json({ error: 'contactId requis' });
    const contracts = await db.getDirectContracts(req.user.id, contactId);
    res.json({ contracts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/contracts', authenticateToken, async (req, res) => {
  try {
    const { contactId, title, description, amount, currency, deadline } = req.body;
    if (!contactId || !title || !title.trim()) {
      return res.status(400).json({ error: 'Titre et destinataire requis' });
    }

    const contractId = 'ctr_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createDirectContract({
      id: contractId,
      user1Id: req.user.id,
      user2Id: contactId,
      title: title.trim(),
      description: description ? description.trim() : '',
      amount: parseFloat(amount) || 0,
      currency: currency || 'FCFA',
      deadline: deadline || null,
      createdBy: req.user.id
    });

    const contracts = await db.getDirectContracts(req.user.id, contactId);
    io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_contract_updated', {
      user1Id: req.user.id,
      user2Id: contactId,
      contracts
    });

    // In-chat interactive announcement card
    const senderName = req.user.displayName || req.user.username;
    const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const annRecord = {
      id: annMsgId,
      channelType: 'private',
      senderId: req.user.id,
      senderName: senderName,
      receiverId: contactId,
      content: JSON.stringify({
        type: 'direct_contract_card',
        contractId: contractId,
        title: title.trim(),
        description: description ? description.trim() : '',
        amount: parseFloat(amount) || 0,
        currency: currency || 'FCFA',
        deadline: deadline || null,
        status: 'pending',
        createdBy: req.user.id,
        senderName: senderName,
        text: `Micro-Contrat proposé : ${title.trim()} (${amount || 0} ${currency || 'FCFA'})`
      }),
      contextData: null,
      is_read: 0,
      timestamp: new Date().toISOString()
    };
    await db.saveMessage(annRecord);
    io.to(`user_${contactId}`).emit('private_message', annRecord);

    pushService.sendNotificationToUser(contactId, {
      title: `Micro-Contrat de ${senderName}`,
      body: `Proposition : "${title.trim()}" (${amount || 0} ${currency || 'FCFA'})`,
      icon: '/img/logos_notif.png',
      data: { url: `/?contact=${req.user.id}`, channel: 'direct', contactId: req.user.id }
    }).catch(e => console.error('[-] Push contract error:', e));

    res.json({ success: true, contractId, contracts, contractRecord: annRecord });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/contracts/:id/action', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { action, contactId, note } = req.body;
    const contract = await db.getDirectContractById(id);
    if (!contract) return res.status(404).json({ error: 'Contrat introuvable' });

    let newStatus = 'pending';
    if (action === 'accept') newStatus = 'accepted';
    else if (action === 'adjust') newStatus = 'adjustment_requested';
    else if (action === 'complete') newStatus = 'completed';
    else if (action === 'reject' || action === 'cancel') newStatus = 'cancelled';

    await db.updateDirectContractStatus(id, newStatus, req.user.id);
    const contracts = await db.getDirectContracts(contract.user1_id, contract.user2_id);
    io.to(`user_${contract.user1_id}`).to(`user_${contract.user2_id}`).emit('direct_contract_updated', {
      user1Id: contract.user1_id,
      user2Id: contract.user2_id,
      contracts
    });

    const actorName = req.user.displayName || req.user.username;
    const targetUserId = (contract.user1_id === req.user.id) ? contract.user2_id : contract.user1_id;

    const actionTextMap = {
      accepted: `Micro-Contrat accepté et scellé par ${actorName}`,
      adjustment_requested: `${actorName} propose un ajustement : ${note || ''}`,
      completed: `Micro-Contrat marqué comme terminé par ${actorName}`,
      cancelled: `Micro-Contrat refusé / annulé par ${actorName}`
    };

    // In-chat interactive update card
    const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const annRecord = {
      id: annMsgId,
      channelType: 'private',
      senderId: req.user.id,
      senderName: actorName,
      receiverId: targetUserId,
      content: JSON.stringify({
        type: 'direct_contract_card',
        contractId: id,
        title: contract.title,
        description: contract.description || '',
        amount: contract.amount || 0,
        currency: contract.currency || 'FCFA',
        deadline: contract.deadline || null,
        status: newStatus,
        createdBy: contract.created_by,
        actionActor: actorName,
        actionNote: note || '',
        senderName: actorName,
        text: actionTextMap[newStatus] || `Micro-Contrat mis à jour`
      }),
      contextData: null,
      is_read: 0,
      timestamp: new Date().toISOString()
    };
    await db.saveMessage(annRecord);
    io.to(`user_${targetUserId}`).emit('private_message', annRecord);

    pushService.sendNotificationToUser(targetUserId, {
      title: `Micro-Contrat : ${contract.title}`,
      body: actionTextMap[newStatus] || `Mise à jour par ${actorName}`,
      icon: '/img/logos_notif.png',
      data: { url: `/?contact=${req.user.id}`, channel: 'direct', contactId: req.user.id }
    }).catch(e => console.error('[-] Push error:', e));

    res.json({ success: true, status: newStatus, contracts, actionRecord: annRecord });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/direct/contracts/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { contactId } = req.query;
    await db.deleteDirectContract(id, req.user.id);
    let contracts = [];
    if (contactId) {
      contracts = await db.getDirectContracts(req.user.id, contactId);
      io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_contract_updated', {
        user1Id: req.user.id,
        user2Id: contactId,
        contracts
      });
    }
    res.json({ success: true, contracts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Échéances & Agenda (Direct Deadlines)
app.get('/api/direct/deadlines', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.query;
    if (!contactId) return res.status(400).json({ error: 'contactId requis' });
    const deadlines = await db.getDirectDeadlines(req.user.id, contactId);
    res.json({ deadlines });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/deadlines', authenticateToken, async (req, res) => {
  try {
    const { contactId, title, description, dueDate, type } = req.body;
    if (!contactId || !title || !dueDate) {
      return res.status(400).json({ error: 'Titre, destinataire et date requis' });
    }

    const deadlineId = 'dl_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createDirectDeadline({
      id: deadlineId,
      user1Id: req.user.id,
      user2Id: contactId,
      title: title.trim(),
      description: description ? description.trim() : '',
      dueDate: dueDate,
      type: type || 'deadline',
      createdBy: req.user.id
    });

    const deadlines = await db.getDirectDeadlines(req.user.id, contactId);
    io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_deadline_updated', {
      user1Id: req.user.id,
      user2Id: contactId,
      deadlines
    });

    const senderName = req.user.displayName || req.user.username;

    // In-chat announcement card
    const annRecord = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
      channel_type: 'private',
      channelType: 'private',
      sender_id: req.user.id,
      senderId: req.user.id,
      sender_name: senderName,
      senderName: senderName,
      receiver_id: contactId,
      receiverId: contactId,
      content: JSON.stringify({
        type: 'direct_deadline_card',
        id: deadlineId,
        title: title.trim(),
        description: description ? description.trim() : '',
        dueDate: dueDate,
        typeLabel: type || 'deadline'
      }),
      is_read: 0,
      timestamp: new Date().toISOString()
    };
    await db.saveMessage(annRecord);
    io.to(`user_${contactId}`).emit('private_message', annRecord);

    pushService.sendNotificationToUser(contactId, {
      title: `Nouvelle Échéance : ${title.trim()}`,
      body: `Planifié par ${senderName} pour le ${new Date(dueDate).toLocaleDateString('fr-FR')}`,
      icon: '/img/logos_notif.png',
      data: { url: `/?contact=${req.user.id}&openDeadlines=true`, channel: 'private', contactId: req.user.id, openDeadlines: true }
    }).catch(e => console.error('[-] Push error:', e));

    res.json({ success: true, deadlineId, deadlines, deadlineRecord: annRecord });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/deadlines/:id/toggle', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { contactId } = req.body;
    const newStatus = await db.toggleDirectDeadlineStatus(id);
    if (!newStatus) return res.status(404).json({ error: 'Échéance introuvable' });

    if (contactId) {
      const deadlines = await db.getDirectDeadlines(req.user.id, contactId);
      io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_deadline_updated', {
        user1Id: req.user.id,
        user2Id: contactId,
        deadlines
      });
    }

    res.json({ success: true, status: newStatus });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/direct/deadlines/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { contactId } = req.query;
    await db.deleteDirectDeadline(id);

    if (contactId) {
      const deadlines = await db.getDirectDeadlines(req.user.id, contactId);
      io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_deadline_updated', {
        user1Id: req.user.id,
        user2Id: contactId,
        deadlines
      });
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Épingles Personnelles (Direct User Pins)
app.get('/api/direct/pins', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.query;
    if (!contactId) return res.status(400).json({ error: 'contactId requis' });
    const pins = await db.getUserDirectPins(req.user.id, contactId);
    res.json({ pins });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/pins', authenticateToken, async (req, res) => {
  try {
    const { contactId, title, content, category } = req.body;
    if (!contactId || !title || !content) {
      return res.status(400).json({ error: 'Titre et contenu requis' });
    }

    const pinId = 'pin_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createUserDirectPin({
      id: pinId,
      userId: req.user.id,
      contactId: contactId,
      title: title.trim(),
      content: content.trim(),
      category: category || 'note'
    });

    const pins = await db.getUserDirectPins(req.user.id, contactId);
    res.json({ success: true, pinId, pins });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/direct/pins/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    await db.deleteUserDirectPin(id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Règlements & Quittances (Direct Payments)
app.get('/api/direct/payments', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.query;
    if (!contactId) return res.status(400).json({ error: 'contactId requis' });
    const payments = await db.getDirectPayments(req.user.id, contactId);
    res.json({ payments });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/payments', authenticateToken, async (req, res) => {
  try {
    const { contactId, contractId, amount, currency, paymentMethod, reference, receiptUrl, note } = req.body;
    if (!contactId || !amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: 'Montant et destinataire requis' });
    }

    const paymentId = 'pay_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    await db.createDirectPayment({
      id: paymentId,
      user1Id: req.user.id,
      user2Id: contactId,
      contractId: contractId || null,
      amount: parseFloat(amount),
      currency: currency || 'FCFA',
      paymentMethod: paymentMethod || 'Mobile Money',
      reference: reference ? reference.trim() : '',
      receiptUrl: receiptUrl || null,
      note: note ? note.trim() : '',
      paidBy: req.user.id
    });

    const payments = await db.getDirectPayments(req.user.id, contactId);
    io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_payment_updated', {
      user1Id: req.user.id,
      user2Id: contactId,
      payments
    });

    const senderName = req.user.displayName || req.user.username;
    const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const annRecord = {
      id: annMsgId,
      channelType: 'private',
      senderId: req.user.id,
      senderName: senderName,
      receiverId: contactId,
      content: JSON.stringify({
        type: 'direct_payment_card',
        paymentId: paymentId,
        amount: parseFloat(amount),
        currency: currency || 'FCFA',
        paymentMethod: paymentMethod || 'Mobile Money',
        reference: reference || '',
        note: note || '',
        status: 'declared',
        paidBy: req.user.id,
        senderName: senderName,
        text: `Versement déclaré : ${amount} ${currency || 'FCFA'} via ${paymentMethod || 'Mobile Money'}`
      }),
      contextData: null,
      is_read: 0,
      timestamp: new Date().toISOString()
    };
    await db.saveMessage(annRecord);
    io.to(`user_${contactId}`).emit('private_message', annRecord);

    pushService.sendNotificationToUser(contactId, {
      title: `Paiement déclaré par ${senderName}`,
      body: `Montant : ${amount} ${currency || 'FCFA'} (${paymentMethod || 'Mobile Money'}) - Cliquez pour confirmer réception`,
      icon: '/img/logos_notif.png',
      data: { url: `/?contact=${req.user.id}`, channel: 'direct', contactId: req.user.id }
    }).catch(e => console.error('[-] Push error:', e));

    res.json({ success: true, paymentId, payments, paymentRecord: annRecord });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/direct/payments/:id/confirm', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { contactId } = req.body;
    await db.confirmDirectPayment(id, req.user.id);

    const payments = await db.getDirectPayments(req.user.id, contactId);
    io.to(`user_${req.user.id}`).to(`user_${contactId}`).emit('direct_payment_updated', {
      user1Id: req.user.id,
      user2Id: contactId,
      payments
    });

    const confirmedPayment = payments.find(p => String(p.id) === String(id));
    const confirmerName = req.user.displayName || req.user.username;
    let confirmRecord = null;

    if (confirmedPayment && contactId) {
      const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      confirmRecord = {
        id: annMsgId,
        channelType: 'private',
        senderId: req.user.id,
        senderName: confirmerName,
        receiverId: contactId,
        content: JSON.stringify({
          type: 'direct_payment_card',
          paymentId: id,
          amount: parseFloat(confirmedPayment.amount) || 0,
          currency: confirmedPayment.currency || 'FCFA',
          paymentMethod: confirmedPayment.payment_method || 'Mobile Money',
          reference: confirmedPayment.reference || '',
          note: confirmedPayment.note || '',
          status: 'confirmed',
          paidBy: confirmedPayment.paid_by,
          confirmedBy: confirmerName,
          senderName: confirmerName,
          text: `Réception de paiement confirmée par ${confirmerName} (${confirmedPayment.amount} ${confirmedPayment.currency || 'FCFA'})`
        }),
        contextData: null,
        is_read: 0,
        timestamp: new Date().toISOString()
      };
      await db.saveMessage(confirmRecord);
      io.to(`user_${contactId}`).emit('private_message', confirmRecord);
    }

    pushService.sendNotificationToUser(contactId, {
      title: `Réception de paiement confirmée`,
      body: `${confirmerName} a confirmé la bonne réception des fonds !`,
      icon: '/img/logos_notif.png',
      data: { url: `/?contact=${req.user.id}`, channel: 'direct', contactId: req.user.id }
    }).catch(e => console.error('[-] Push error:', e));

    res.json({ success: true, payments, confirmRecord });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Coffre-fort Documents & Médias Partagés (Direct Files)
app.get('/api/direct/files', authenticateToken, async (req, res) => {
  try {
    const { contactId } = req.query;
    if (!contactId) return res.status(400).json({ error: 'contactId requis' });
    const files = await db.getDirectFiles(req.user.id, contactId);
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3e. Collaborative Salon Endpoints: Files, Pinned Messages, Polls & Meetings
app.get('/api/salons/:id/files', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const files = await db.getSalonMediaFiles(id);
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/pin-message', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { messageId } = req.body;
    const pinnedMessage = await db.setUniversalPinnedMessage('salon', id, messageId || null);
    io.to(`salon_${id}`).emit('salon_pinned_update', {
      salonId: id,
      messageId: messageId || null,
      message: pinnedMessage
    });
    res.json({ success: true, pinnedMessage });
  } catch (err) {
    if (err.message === 'LIMIT_REACHED' || err.code === 'LIMIT_REACHED') {
      return res.status(400).json({
        success: false,
        error: 'Limite atteinte : Vous pouvez épingler jusqu\'à 5 messages maximum. Veuillez dépingler un message avant d\'en ajouter un nouveau.',
        code: 'LIMIT_REACHED'
      });
    }
    res.status(500).json({ error: err.message });
  }
});

function getPrivatePairKey(id1, id2) {
  return [String(id1), String(id2)].sort().join('_');
}

app.post('/api/chat/pin-message', authenticateToken, async (req, res) => {
  try {
    const { channelType, targetId, messageId, action = 'pin' } = req.body;
    if (!channelType || !targetId) {
      return res.status(400).json({ error: 'channelType et targetId sont requis' });
    }

    if (channelType === 'salon') {
      if (req.user.role !== 'admin') {
        const members = await db.getSalonMembers(targetId);
        if (!members || !members.some(m => m.id === req.user.id)) {
          return res.status(403).json({ error: 'Accès non autorisé à ce Salon' });
        }
      }
    }

    let actualTargetId = targetId;
    if (channelType === 'private') {
      actualTargetId = getPrivatePairKey(req.user.id, targetId);
    }

    const pinnedMessages = await db.setUniversalPinnedMessage(channelType, actualTargetId, messageId, action);

    // Broadcast to room & participants
    if (channelType === 'salon') {
      io.to(`salon_${targetId}`).emit('chat_pinned_update', { channelType, targetId, pinnedMessages });
      io.to(`salon_${targetId}`).emit('salon_pinned_update', { salonId: targetId, pinnedMessages });
    } else if (channelType === 'private') {
      io.to(`user_${targetId}`).emit('chat_pinned_update', { channelType, targetId: req.user.id, pinnedMessages });
      io.to(`user_${req.user.id}`).emit('chat_pinned_update', { channelType, targetId, pinnedMessages });
    } else {
      io.to(`user_${targetId}`).emit('chat_pinned_update', { channelType, targetId, pinnedMessages });
      io.to('admin_room').emit('chat_pinned_update', { channelType, targetId, pinnedMessages });
    }

    res.json({ success: true, pinnedMessages });
  } catch (err) {
    if (err.message === 'LIMIT_REACHED' || err.code === 'LIMIT_REACHED') {
      return res.status(400).json({
        success: false,
        error: 'Limite atteinte : Vous pouvez épingler jusqu\'à 5 messages maximum. Veuillez dépingler un message avant d\'en ajouter un nouveau.',
        code: 'LIMIT_REACHED'
      });
    }
    console.error('[-] Error pinning message:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/chat/pinned-messages', authenticateToken, async (req, res) => {
  try {
    const { channelType, targetId } = req.query;
    if (!channelType || !targetId) {
      return res.status(400).json({ error: 'channelType et targetId sont requis' });
    }

    if (channelType === 'salon') {
      if (req.user.role !== 'admin') {
        const members = await db.getSalonMembers(targetId);
        if (!members || !members.some(m => m.id === req.user.id)) {
          return res.status(403).json({ error: 'Accès non autorisé à ce Salon' });
        }
      }
    }

    let actualTargetId = targetId;
    if (channelType === 'private') {
      actualTargetId = getPrivatePairKey(req.user.id, targetId);
    }

    const pinnedMessages = await db.getUniversalPinnedMessages(channelType, actualTargetId);
    res.json({ pinnedMessages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/polls/create', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { question, options } = req.body;
    if (!question || !Array.isArray(options) || options.length < 2) {
      return res.status(400).json({ error: 'La question et au moins 2 options sont requises' });
    }
    const pollId = `poll_${uuidv4()}`;
    const cleanOptions = options.map(o => String(o).trim()).filter(Boolean);
    const poll = await db.createPoll({
      id: pollId,
      salonId: id,
      creatorId: req.user.id,
      question: question.trim(),
      options: cleanOptions
    });

    // Save a special poll message in channel
    const pollMsgId = `msg_${uuidv4()}`;
    const pollData = {
      type: 'poll',
      pollId: pollId,
      text: `[Sondage] ${question.trim()}`
    };

    await db.saveMessage({
      id: pollMsgId,
      senderId: req.user.id,
      senderName: req.user.displayName || req.user.username,
      receiverId: id,
      channelType: 'salon',
      content: JSON.stringify(pollData)
    });

    const msgRecord = {
      id: pollMsgId,
      senderId: req.user.id,
      sender_id: req.user.id,
      senderName: req.user.displayName || req.user.username,
      sender_name: req.user.displayName || req.user.username,
      receiverId: id,
      receiver_id: id,
      channelType: 'salon',
      channel_type: 'salon',
      content: JSON.stringify(pollData),
      pollId: pollId,
      poll_id: pollId,
      timestamp: new Date().toISOString()
    };

    io.to(`salon_${id}`).emit('new_salon_message', msgRecord);

    io.to(`salon_${id}`).emit('salon_poll_created', {
      salonId: id,
      poll: poll,
      messageId: pollMsgId,
      senderName: req.user.displayName || req.user.username
    });

    res.json({ success: true, poll });
  } catch (err) {
    console.error('[-] Error creating poll:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/polls/:id/vote', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { optionIndex } = req.body;
    if (optionIndex === undefined || optionIndex === null) {
      return res.status(400).json({ error: 'Option invalide' });
    }
    const targetPoll = await db.getPollById(id);
    if (!targetPoll) return res.status(404).json({ error: 'Sondage introuvable' });
    if (req.user.role !== 'admin') {
      const members = await db.getSalonMembers(targetPoll.salon_id);
      if (!members || !members.some(m => m.id === req.user.id)) {
        return res.status(403).json({ error: 'Accès non autorisé à ce Salon' });
      }
    }
    const poll = await db.votePoll(id, req.user.id, optionIndex);
    if (poll) {
      io.to(`salon_${poll.salon_id}`).emit('poll_vote_update', {
        poll: poll
      });
    }
    res.json({ success: true, poll });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/polls/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const poll = await db.getPollById(id);
    if (!poll) return res.status(404).json({ error: 'Sondage introuvable' });
    if (req.user.role !== 'admin') {
      const members = await db.getSalonMembers(poll.salon_id);
      if (!members || !members.some(m => m.id === req.user.id)) {
        return res.status(403).json({ error: 'Accès non autorisé à ce Salon' });
      }
    }
    res.json({ poll });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/meeting/start', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });

    const roomName = `DigiCom_Salon_${id}`;
    const senderName = req.user.displayName || req.user.username;

    // Enregistrement du message d'invitation dans le salon
    const msgId = `msg_${uuidv4()}`;
    const meetingData = {
      type: 'meeting',
      roomName: roomName,
      startedBy: senderName,
      text: `[Réunion] ${senderName} a démarré une réunion vidéo dans ce salon.`
    };

    await db.saveMessage({
      id: msgId,
      senderId: req.user.id,
      senderName: senderName,
      receiverId: id,
      channelType: 'salon',
      content: JSON.stringify(meetingData)
    });

    const msgRecord = {
      id: msgId,
      senderId: req.user.id,
      sender_id: req.user.id,
      senderName: senderName,
      sender_name: senderName,
      receiverId: id,
      receiver_id: id,
      channelType: 'salon',
      channel_type: 'salon',
      content: JSON.stringify(meetingData),
      timestamp: new Date().toISOString()
    };

    io.to(`salon_${id}`).emit('new_salon_message', msgRecord);

    // Broadcast socket de la réunion
    io.to(`salon_${id}`).emit('salon_meeting_started', {
      salonId: id,
      salonName: salon.name,
      roomName: roomName,
      startedBy: senderName,
      startedById: req.user.id
    });

    // Notification Push & Sockets ciblés à tous les autres membres
    try {
      const members = await db.getSalonMembers(id);
      for (const m of members) {
        if (m.id !== req.user.id) {
          // Socket individuel pour avertir l'utilisateur même s'il est dans un autre chat ou onglet
          io.to(`user_${m.id}`).emit('salon_meeting_started', {
            salonId: id,
            salonName: salon.name,
            roomName: roomName,
            startedBy: senderName,
            startedById: req.user.id
          });

          pushService.sendNotificationToUser(m.id, {
            title: `📞 Réunion en direct : ${salon.name}`,
            body: `${senderName} a démarré une réunion. Cliquez pour rejoindre.`,
            icon: '/img/icon-192.png',
            badge: '/img/icon-192.png',
            tag: `meeting-${id}`,
            requireInteraction: true,
            data: {
              type: 'meeting',
              salonId: id,
              salonName: salon.name,
              roomName: roomName,
              startedBy: senderName,
              url: `/?openSalonMeeting=true&salonId=${id}&roomName=${encodeURIComponent(roomName)}`
            }
          }).catch(err => console.error('[-] Push error for salon meeting:', err));
        }
      }
    } catch (pushErr) {
      console.warn('[-] Notification push salon meeting failed:', pushErr.message);
    }

    res.json({ success: true, roomName, salonName: salon.name });
  } catch (err) {
    console.error('[-] Error starting salon meeting:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/meeting/end', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const endedBy = req.user.displayName || req.user.username;
    const result = await db.endSalonMeeting(id, endedBy, req.user.id);

    if (result && result.error) {
      return res.status(403).json({ error: result.error });
    }

    if (result && result.messageId) {
      // 1. Événement temps réel pour clôture de réunion
      io.to(`salon_${id}`).emit('salon_meeting_ended', {
        salonId: id,
        messageId: result.messageId,
        meetingData: result.updatedData
      });

      // 2. Mise à jour automatique de la carte de message dans le fil
      io.to(`salon_${id}`).emit('message_edited', {
        messageId: result.messageId,
        newContent: JSON.stringify(result.updatedData),
        is_edited: 0
      });
    }

    res.json({ success: true, ended: Boolean(result && result.messageId) });
  } catch (err) {
    console.error('[-] Error ending salon meeting:', err);
    res.status(500).json({ error: err.message });
  }
});

function formatMeetingFrenchDate(isoString) {
  try {
    const d = new Date(isoString);
    return d.toLocaleString('fr-FR', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return isoString;
  }
}

app.post('/api/salons/:id/meeting/schedule', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, scheduledAt, description } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Le titre de la réunion est obligatoire.' });
    }
    if (!scheduledAt) {
      return res.status(400).json({ error: 'La date et l\'heure de la réunion sont obligatoires.' });
    }

    const salon = await db.getSalonById(id);
    if (!salon) return res.status(404).json({ error: 'Salon introuvable' });

    const senderName = req.user.displayName || req.user.username;
    const shortUuid = crypto.randomBytes(4).toString('hex');
    const roomName = `DigiCom_Salon_${id}_${shortUuid}`;
    const cleanTitle = title.trim();
    const cleanDesc = (description || '').trim();
    const formattedDate = formatMeetingFrenchDate(scheduledAt);

    const meetingData = {
      type: 'scheduled_meeting',
      meetingId: `meet_${crypto.randomBytes(8).toString('hex')}`,
      title: cleanTitle,
      description: cleanDesc,
      scheduledAt: new Date(scheduledAt).toISOString(),
      roomName: roomName,
      startedBy: senderName,
      startedById: req.user.id,
      status: 'scheduled',
      reminderSent: false,
      text: `[Réunion programmée] ${cleanTitle} le ${formattedDate}`
    };

    const msgRecord = await db.scheduleSalonMeeting(id, meetingData, req.user.id, senderName);

    // Diffusion en direct dans le salon
    io.to(`salon_${id}`).emit('new_salon_message', msgRecord);
    io.to(`salon_${id}`).emit('salon_meeting_scheduled', {
      salonId: id,
      salonName: salon.name,
      meetingData: meetingData
    });

    // 1ère Alerte Push immédiate à tous les membres du salon (sauf le créateur)
    try {
      const members = await db.getSalonMembers(id);
      const origin = process.env.APP_URL || 'https://chat.digiroys.app';
      let salonAvatar = (salon && salon.avatar_url) ? salon.avatar_url : '/img/logos_notif.png';
      const absoluteSalonIcon = new URL(salonAvatar, origin).href;

      for (const m of members) {
        if (m.id !== req.user.id) {
          io.to(`user_${m.id}`).emit('salon_meeting_scheduled', {
            salonId: id,
            salonName: salon.name,
            meetingData: meetingData
          });

          pushService.sendNotificationToUser(m.id, {
            title: `📅 Réunion programmée : ${salon.name}`,
            body: `${senderName} a programmé "${cleanTitle}" pour le ${formattedDate}.`,
            icon: absoluteSalonIcon,
            badge: `${origin}/img/badge-72.webp`,
            tag: `salon-${id}-meeting-${meetingData.meetingId}`,
            data: {
              type: 'scheduled_meeting',
              salonId: id,
              salonName: salon.name,
              roomName: roomName,
              scheduledAt: meetingData.scheduledAt,
              url: `/?salon=${id}`
            }
          }).catch(err => console.error('[-] Push error for scheduled salon meeting:', err));
        }
      }
    } catch (pushErr) {
      console.warn('[-] Notification push scheduled salon meeting failed:', pushErr.message);
    }

    res.json({ success: true, message: msgRecord, meetingData });
  } catch (err) {
    console.error('[-] Error scheduling salon meeting:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/salons/:id/meeting/start-scheduled', authenticateToken, requireSalonMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { messageId } = req.body;

    if (!messageId) {
      return res.status(400).json({ error: 'Identifiant de message manquant.' });
    }

    const result = await db.startScheduledSalonMeeting(id, messageId, req.user.id);
    if (result && result.error) {
      return res.status(403).json({ error: result.error });
    }

    const { updatedData, salonName } = result;

    // Broadcast socket à tout le salon
    io.to(`salon_${id}`).emit('salon_meeting_started', {
      salonId: id,
      salonName: salonName,
      roomName: updatedData.roomName,
      startedBy: updatedData.startedBy,
      startedById: updatedData.startedById,
      messageId: messageId,
      isScheduled: true
    });

    // Mettre à jour le message dans le chat
    io.to(`salon_${id}`).emit('message_edited', {
      messageId: messageId,
      newContent: JSON.stringify(updatedData),
      is_edited: 0
    });

    // Notification Push à tous les membres du salon (sauf l'hôte)
    try {
      const members = await db.getSalonMembers(id);
      for (const m of members) {
        if (m.id !== req.user.id) {
          io.to(`user_${m.id}`).emit('salon_meeting_started', {
            salonId: id,
            salonName: salonName,
            roomName: updatedData.roomName,
            startedBy: updatedData.startedBy,
            startedById: updatedData.startedById,
            messageId: messageId,
            isScheduled: true
          });

          pushService.sendNotificationToUser(m.id, {
            title: `📞 Réunion EN DIRECT : ${salonName}`,
            body: `${updatedData.startedBy} a démarré la réunion "${updatedData.title || 'Réunion'}". Cliquez pour rejoindre !`,
            icon: '/img/icon-192.png',
            badge: '/img/icon-192.png',
            tag: `meeting-${id}`,
            requireInteraction: true,
            data: {
              type: 'meeting',
              salonId: id,
              salonName: salonName,
              roomName: updatedData.roomName,
              startedBy: updatedData.startedBy,
              url: `/?openSalonMeeting=true&salonId=${id}&roomName=${encodeURIComponent(updatedData.roomName)}`
            }
          }).catch(err => console.error('[-] Push error for started scheduled meeting:', err));
        }
      }
    } catch (pushErr) {
      console.warn('[-] Notification push started scheduled meeting failed:', pushErr.message);
    }

    res.json({ success: true, roomName: updatedData.roomName, salonName, meetingData: updatedData });
  } catch (err) {
    console.error('[-] Error starting scheduled salon meeting:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Me
app.get('/api/me', authenticateToken, async (req, res) => {
  try {
    const user = await db.getUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'Utilisateur introuvable' });
    const token = generateToken(user);
    res.cookie('digicom_token', token, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60 * 1000
    });
    res.json({ user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Logout
app.post('/api/logout', async (req, res) => {
  try {
    const { endpoint } = req.body || {};
    if (endpoint) {
      await db.deleteSubscriptionByEndpoint(endpoint);
    }
  } catch (e) { }
  res.clearCookie('digicom_token');
  res.json({ success: true });
});

// 6. Users List & User Creation (Admin only)
app.get('/api/users', authenticateToken, async (req, res) => {
  try {
    const users = await db.getAllUsers();
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/users', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Action réservée à l\'administrateur.' });
    }

    const { username, displayName, password, role } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Identifiant et mot de passe requis.' });
    }

    const existing = await db.getUserByUsername(username);
    if (existing) {
      return res.status(400).json({ error: 'Cet identifiant existe déjà.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const userId = 'user_' + Date.now();
    await db.createUser({
      id: userId,
      username,
      displayName: displayName || username,
      passwordHash,
      role: role === 'admin' ? 'admin' : 'family'
    });

    res.json({ success: true, userId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update / Rename User (Admin only)
app.put('/api/users/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Action réservée à l\'administrateur.' });
    }

    const { userId } = req.params;
    const { username, displayName, password, role } = req.body;

    if (!username) {
      return res.status(400).json({ error: 'L\'identifiant est requis.' });
    }

    const existingUser = await db.getUserById(userId);
    if (!existingUser) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }

    // Check username collision with others
    const sameUsername = await db.getUserByUsername(username);
    if (sameUsername && sameUsername.id !== userId) {
      return res.status(400).json({ error: 'Cet identifiant est déjà utilisé par un autre membre.' });
    }

    let passwordHash = null;
    if (password && password.trim().length >= 6) {
      passwordHash = await bcrypt.hash(password.trim(), 10);
    }

    let finalRole = role || existingUser.role;
    if (existingUser.username === 'roys' || existingUser.id === 'admin_1787418791018') {
      finalRole = 'admin';
    }

    await db.updateUser(userId, {
      username,
      displayName: displayName || username,
      passwordHash,
      role: finalRole
    });

    res.json({ success: true, message: 'Utilisateur mis à jour avec succès.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete User (Admin only)
app.delete('/api/users/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Action réservée à l\'administrateur.' });
    }

    const { userId } = req.params;

    if (userId === req.user.id) {
      return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte Administrateur.' });
    }

    await db.deleteUser(userId);
    res.json({ success: true, message: 'Utilisateur et historique supprimés.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// SuperAdmin Control API Endpoints
// ----------------------------------------------------
function disconnectAllUserSockets(targetUserId, reasonMsg) {
  const uidKey = String(targetUserId);
  const sockSet = onlineUsers.get(uidKey);
  if (sockSet && sockSet.size > 0) {
    for (const sockId of Array.from(sockSet)) {
      const socketInstance = io.sockets.sockets.get(sockId);
      if (socketInstance) {
        socketInstance.emit('force_disconnect', { reason: reasonMsg });
        socketInstance.disconnect(true);
      }
    }
  }
  onlineUsers.delete(uidKey);
  io.emit('presence_update', {
    userId: uidKey,
    status: 'offline',
    onlineUserIds: Array.from(onlineUsers.keys())
  });
}

app.get('/api/admin/metrics', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const metrics = await db.getAdminMetrics();

    let onlineSocketsCount = 0;
    const userTabCounts = {};
    for (const [uid, sockSet] of onlineUsers.entries()) {
      const count = sockSet instanceof Set ? sockSet.size : 1;
      if (count > 0) {
        onlineSocketsCount += count;
        userTabCounts[uid] = count;
      }
    }

    const onlineUserIds = Object.keys(userTabCounts);
    const onlineUsersList = [];

    for (const uid of onlineUserIds) {
      const u = await db.getUserById(uid);
      if (u) {
        onlineUsersList.push({
          id: u.id,
          username: u.username,
          displayName: u.display_name,
          role: u.role,
          activeTabs: userTabCounts[uid]
        });
      }
    }

    const mem = process.memoryUsage();
    const memoryMb = Math.round(mem.rss / (1024 * 1024));
    const uptimeHours = Math.round((process.uptime() / 3600) * 10) / 10;

    res.json({
      success: true,
      metrics: {
        ...metrics,
        online_sockets: onlineSocketsCount,
        online_users_count: onlineUserIds.length,
        server_memory_mb: memoryMb,
        server_uptime_hours: uptimeHours
      },
      online_users_list: onlineUsersList
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/admin/users', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const users = await db.getAllUsersForAdmin();
    const onlineSet = new Set();
    for (const [uid, sockSet] of onlineUsers.entries()) {
      if (!sockSet || !(sockSet instanceof Set) || sockSet.size > 0) {
        onlineSet.add(String(uid));
      }
    }

    const enrichedUsers = users.map(u => ({
      ...u,
      is_online: onlineSet.has(String(u.id))
    }));

    res.json({ success: true, users: enrichedUsers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/users/ban', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const { userId, banState } = req.body;
    if (!userId) return res.status(400).json({ error: 'userId requis.' });
    if (userId === req.user.id) return res.status(400).json({ error: 'Vous ne pouvez pas vous bannir vous-même.' });

    await db.banUser(userId, banState);

    if (banState) {
      bannedUserIds.add(String(userId));
      disconnectAllUserSockets(userId, 'Votre compte a été suspendu par le SuperAdmin.');
    } else {
      bannedUserIds.delete(String(userId));
    }

    res.json({ success: true, is_banned: banState ? 1 : 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/users/nuke/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const { userId } = req.params;
    if (!userId) return res.status(400).json({ error: 'userId requis.' });
    if (userId === req.user.id) return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte SuperAdmin.' });

    const targetUser = await db.getUserById(userId);
    if (targetUser && targetUser.role === 'admin') {
      return res.status(400).json({ error: 'Impossible de purger un compte Administrateur.' });
    }

    deletedUserIds.add(String(userId));
    bannedUserIds.delete(String(userId));
    disconnectAllUserSockets(userId, 'Votre compte et vos données ont été définitivement supprimés.');

    const nukeResult = await db.nukeUser(userId);

    if (nukeResult.filesToUnlink && nukeResult.filesToUnlink.length > 0) {
      nukeResult.filesToUnlink.forEach(relPath => {
        try {
          const fileName = path.basename(String(relPath || ''));
          if (!fileName || fileName.includes('..')) return;

          const localUploadPath = path.join(uploadsDir, fileName);
          if (fs.existsSync(localUploadPath)) {
            fs.unlinkSync(localUploadPath);
          }
          const legacyPublicPath = path.join(__dirname, '../public/uploads', fileName);
          if (fs.existsSync(legacyPublicPath)) {
            fs.unlinkSync(legacyPublicPath);
          }
          deleteFileFromRemoteStorage(fileName);
        } catch (e) { }
      });
    }

    io.emit('user_nuked', { userId: String(userId) });
    logger.info('ADMIN', `SuperAdmin ${req.user.username} nuked user ${targetUser ? targetUser.username : userId} (${userId})`);

    res.json({ success: true, message: 'Utilisateur et l\'ensemble de ses données purgés avec succès.' });
  } catch (err) {
    logger.error('ADMIN', `Error nuking user ${req.params.userId}: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Admin: Get pending password reset requests
app.get('/api/admin/reset-requests', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const requests = await db.getPendingResetRequests();
    res.json({ success: true, requests });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Approve a request and generate a 6-digit temporary code
app.post('/api/admin/reset-requests/:id/generate', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const requestId = parseInt(req.params.id, 10);
    if (!requestId) return res.status(400).json({ error: 'ID de demande invalide.' });

    const tempCode = String(crypto.randomInt(100000, 999999));
    const tempCodeHash = await bcrypt.hash(tempCode, 10);
    const expiresAt = Date.now() + 15 * 60 * 1000;

    const result = await db.approveResetRequest(requestId, tempCodeHash, tempCode, expiresAt);
    if (result.changes === 0) {
      return res.status(400).json({ error: 'Demande introuvable ou déjà traitée.' });
    }

    res.json({ success: true, tempCode, expiresAt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: Direct generation of a temporary 6-digit reset code for any user
app.post('/api/admin/users/:userId/generate-reset-code', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const targetUser = await db.getUserById(req.params.userId);
    if (!targetUser) return res.status(404).json({ error: 'Utilisateur introuvable.' });

    const reqRes = await db.createPasswordResetRequest(targetUser.id, targetUser.username);
    const tempCode = String(crypto.randomInt(100000, 999999));
    const tempCodeHash = await bcrypt.hash(tempCode, 10);
    const expiresAt = Date.now() + 15 * 60 * 1000;

    await db.approveResetRequest(reqRes.lastID, tempCodeHash, tempCode, expiresAt);
    res.json({ success: true, tempCode, expiresAt, username: targetUser.username });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/broadcast', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    const { message, title, imageUrl } = req.body || {};
    if (!message || !message.trim()) return res.status(400).json({ error: 'Message d\'annonce requis.' });

    const cleanMsg = String(message).replace(/\r\n/g, '\n').trim();
    const cleanTitle = (title && String(title).trim()) ? String(title).trim() : 'Annonce Officielle DigiCom';
    const cleanImageUrl = (imageUrl && String(imageUrl).trim()) ? String(imageUrl).trim() : null;

    // 0. Enregistrer l'annonce en base de données pour consultation ultérieure
    const createdAnnouncement = await db.createSystemAnnouncement({
      title: cleanTitle,
      content: cleanMsg,
      imageUrl: cleanImageUrl,
      authorId: req.user.id,
      authorName: req.user.displayName || req.user.username || 'Direction'
    });

    const announcementPayload = {
      id: createdAnnouncement.id,
      title: cleanTitle,
      content: cleanMsg,
      image_url: cleanImageUrl,
      timestamp: createdAnnouncement.created_at || new Date().toISOString(),
      author_name: createdAnnouncement.author_name
    };

    // 1. Diffuser en temps réel via WebSockets à tous les utilisateurs connectés
    io.emit('admin_announcement', announcementPayload);

    // 2. Diffuser par Push (FCM Android Natif + Web Push PWA/Desktop) à TOUS les appareils enregistrés
    const inlineImgMatch = cleanMsg.match(/!\[[^\]]*\]\(((?:\/uploads\/|https?:\/\/)[^)\s]+)\)/);
    const effectivePushImgUrl = cleanImageUrl || (inlineImgMatch ? inlineImgMatch[1] : '');
    const plainPreview = cleanMsg
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/^#{1,3}\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\s*\n+\s*/g, ' • ')
      .trim();
    const origin = process.env.APP_URL || 'https://chat.digiroys.app';
    const absoluteImg = effectivePushImgUrl ? new URL(effectivePushImgUrl, origin).href : '';

    pushService.sendNotificationToAll({
      title: cleanTitle,
      body: plainPreview.length > 140 ? plainPreview.substring(0, 137) + '...' : plainPreview,
      icon: '/img/logos_notif.png',
      badge: '/img/badge-72.webp',
      image: absoluteImg || undefined,
      tag: `announcement_${createdAnnouncement.id}`,
      data: {
        type: 'admin_announcement',
        tag: `announcement_${createdAnnouncement.id}`,
        announcementId: String(createdAnnouncement.id),
        title: cleanTitle,
        image: absoluteImg,
        url: `/?announcement=${createdAnnouncement.id}`
      }
    }).catch(err => console.error('[-] Error sending broadcast push notification:', err));

    res.json({ success: true, message: 'Annonce diffusée en direct et par notification Push à tous les membres.', announcement: announcementPayload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint pour récupérer le fil complet des annonces officielles actives (Canal DigiCom Officiel)
app.get('/api/announcements', authenticateToken, async (req, res) => {
  try {
    const announcements = await db.getActiveSystemAnnouncements(50);
    res.json({ success: true, announcements: announcements || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint pour récupérer la dernière annonce officielle active au démarrage de l'app
app.get('/api/announcements/latest', authenticateToken, async (req, res) => {
  try {
    const announcement = await db.getLatestSystemAnnouncement();
    res.json({ success: true, announcement: announcement || null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint pour désactiver/purger l'annonce active par l'administrateur
app.post('/api/admin/announcements/clear', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé au SuperAdmin.' });
    }
    await db.deactivateAllSystemAnnouncements();
    io.emit('admin_announcements_cleared');
    res.json({ success: true, message: 'Les annonces officielles ont été archivées/désactivées avec succès.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. VAPID Public Key
app.get(['/vapid-public-key', '/api/vapid-public-key'], (req, res) => {
  res.json({ publicKey: pushService.getPublicKey() });
});

// 8. Register Push Subscription (Authenticated & Scoped)
app.post('/api/subscribe', authenticateToken, async (req, res) => {
  try {
    const { subscription } = req.body || {};
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return res.status(400).json({ error: 'Données de souscription invalides.' });
    }

    const subUserId = req.user.id;
    const ua = String(req.headers['user-agent'] || '');

    // Never register browser Web Push inside Native Android WebView wrapper (Native FCM handles all pushes)
    if (/DigiComNativeAndroid|;\s*wv\)/i.test(ua)) {
      return res.json({ success: true, skipped: 'native_fcm_preferred' });
    }

    let platform = 'desktop-web';
    if (/android/i.test(ua)) {
      platform = 'android-web';
      const existing = await db.getSubscriptionsByUserId(subUserId);
      if (Array.isArray(existing) && existing.some(s => s && String(s.endpoint || '').startsWith('fcm:'))) {
        return res.json({ success: true, skipped: 'native_fcm_already_active' });
      }
    } else if (/iphone|ipad|ipod/i.test(ua)) {
      platform = 'ios-web';
    }

    await db.saveSubscription({
      userId: subUserId,
      endpoint: subscription.endpoint,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      platform
    });
    await db.deduplicateUserPushSubscriptions(subUserId);
    pushService.invalidateUserCache(subUserId);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8b. Unsubscribe Push Endpoint (Call on logout or toggle off)
app.post('/api/unsubscribe', async (req, res) => {
  try {
    const { endpoint } = req.body || {};
    if (endpoint) {
      await db.deleteSubscriptionByEndpoint(endpoint);
      pushService.invalidateAllPushCache();
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8c. Register Native Android FCM Token (100% Chrome-free native push)
app.post('/api/fcm/subscribe', authenticateToken, async (req, res) => {
  try {
    const { fcmToken, oldWebPushEndpoint, deviceId, dismissCapable } = req.body || {};
    if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.trim().length < 20) {
      return res.status(400).json({ error: 'Token FCM invalide.' });
    }
    const cleanToken = fcmToken.trim();
    const subUserId = req.user.id;
    const ua = String(req.headers['user-agent'] || '');
    const uaMatch = ua.match(/DigiComNativeAndroid\/(\d+\.\d+\.\d+(?:\.\d+)?)/i);
    const uaSupportsDismiss = Boolean(uaMatch && uaMatch[1] >= '1.0.2.4');
    const supportsSilentDismiss = Boolean(dismissCapable || uaSupportsDismiss);

    // Remove any duplicate Chrome Web Push subscription on this exact phone if provided
    if (oldWebPushEndpoint && typeof oldWebPushEndpoint === 'string') {
      await db.deleteSubscriptionByEndpoint(oldWebPushEndpoint);
    }

    await db.saveSubscription({
      userId: subUserId,
      endpoint: `fcm:${cleanToken}`,
      p256dh: supportsSilentDismiss ? 'fcm-native-v2' : 'fcm-native',
      auth: (deviceId && String(deviceId).slice(0, 64)) || 'android-native',
      platform: 'android-fcm'
    });
    await db.deduplicateUserPushSubscriptions(subUserId);
    pushService.invalidateUserCache(subUserId);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8d. Native Android Notification Quick-Reply & Mark-Read Action Endpoint (HMAC verified)
app.post('/api/fcm/action', async (req, res) => {
  try {
    const { action, actionToken, replyText } = req.body || {};
    const verified = pushService.verifyFcmActionToken(actionToken);
    if (!verified || !verified.userId) {
      return res.status(401).json({ error: 'Jeton d\'action invalide ou expiré.' });
    }

    const userRecord = await db.getUserById(verified.userId);
    if (!userRecord) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    const senderName = userRecord.display_name || userRecord.displayName || userRecord.username || 'Membre';

    if (action === 'mark_read') {
      if (verified.contactId) {
        await db.markMessagesAsRead(verified.userId, verified.contactId);
        io.to(`user_${verified.contactId}`).emit('messages_read_by_recipient', { readerId: verified.userId });
      } else if (verified.salonId) {
        await db.markSalonMessagesAsRead(verified.salonId, verified.userId);
        io.to(`salon_${verified.salonId}`).emit('salon_messages_read', {
          salonId: verified.salonId,
          readerId: verified.userId,
          readerName: senderName
        });
      }
      syncUserReadAndDismiss(verified.userId, {
        contactId: verified.contactId,
        salonId: verified.salonId
      });
      return res.json({ success: true });
    }

    if (action === 'reply' && replyText && String(replyText).trim()) {
      const cleanReply = String(replyText).trim();
      if (verified.salonId) {
        const result = await processAndDeliverSalonMessage(verified.userId, senderName, {
          salonId: verified.salonId,
          content: { type: 'text', text: cleanReply }
        });
        if (result && result.error) return res.status(result.status || 400).json({ error: result.error });
        try {
          await db.markSalonMessagesAsRead(verified.salonId, verified.userId);
          io.to(`salon_${verified.salonId}`).emit('salon_messages_read', { salonId: verified.salonId, readerId: verified.userId });
        } catch (e) { }
        return res.json({ success: true });
      }
      if (verified.contactId) {
        const result = await processAndDeliverPrivateMessage(verified.userId, senderName, {
          receiverId: verified.contactId,
          content: { type: 'text', text: cleanReply }
        });
        if (result && result.error) return res.status(result.status || 400).json({ error: result.error });
        try {
          await db.markMessagesAsRead(verified.userId, verified.contactId);
          io.to(`user_${verified.contactId}`).emit('messages_read_by_recipient', { readerId: verified.userId });
        } catch (e) { }
        return res.json({ success: true });
      }
    }

    return res.status(400).json({ error: 'Action non prise en charge.' });
  } catch (err) {
    console.error('[-] Error in POST /api/fcm/action:', err);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

// 9. Contacts List for 1-to-1 DMs (Admin sees all, members see admin only)
app.get('/api/contacts', authenticateToken, async (req, res) => {
  try {
    const contacts = await db.getContactsForUser(req.user.id, req.user.role);
    res.json({ contacts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10. Message History (Direct 1-to-1 or Channel)
app.get('/api/history/direct/:targetUserId', authenticateToken, async (req, res) => {
  try {
    const { targetUserId } = req.params;
    const { limit, before } = req.query;
    await db.markMessagesAsRead(req.user.id, targetUserId);
    io.to(`user_${targetUserId}`).emit('messages_read_by_recipient', { readerId: req.user.id });
    if (!before) {
      syncUserReadAndDismiss(req.user.id, { contactId: targetUserId });
    }
    const messages = await db.getDirectMessages(req.user.id, targetUserId, req.user.role, limit || 20, before || null);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10a-2. In-Chat Message Search Endpoint
app.get('/api/messages/search', authenticateToken, async (req, res) => {
  try {
    const { contactId, salonId, q } = req.query;
    if (!q || q.trim().length < 1) {
      return res.json({ messages: [] });
    }
    const messages = await db.searchInChatMessages(req.user.id, contactId, salonId, q.trim(), req.user.role, 20);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10a-3. Instant Direct Message Context (Teleport to Pinned / Searched Message)
app.get('/api/messages/:messageId/context', authenticateToken, async (req, res) => {
  try {
    const { messageId } = req.params;
    console.log(`[+] [CONTEXT-TELEPORT] Fetching context for ${messageId} (User: ${req.user.id}, Role: ${req.user.role})`);
    const context = await db.getMessageContext(messageId, req.user.id, req.user.role, 10, 10);
    if (!context) {
      console.warn(`[-] [CONTEXT-TELEPORT] Message ${messageId} not found or unauthorized for ${req.user.id}`);
      return res.status(404).json({ error: 'Message non trouvé ou accès non autorisé' });
    }
    console.log(`[+] [CONTEXT-TELEPORT] Context found: ${context.messages.length} messages returned`);
    res.json(context);
  } catch (err) {
    console.error('[-] [CONTEXT-TELEPORT] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// 10b. Delete / Recall Message REST Endpoint
app.delete('/api/messages/:messageId', authenticateToken, async (req, res) => {
  try {
    const { messageId } = req.params;
    const msg = await db.getMessageById(messageId);
    if (!msg) {
      return res.status(404).json({ error: 'Message introuvable.' });
    }

    const isSender = String(msg.sender_id) === String(req.user.id);
    const isAdmin = req.user.role === 'admin';
    let isSalonAdminOrCreator = false;

    if (msg.channel_type === 'salon' && msg.receiver_id) {
      const salon = await db.getSalonById(msg.receiver_id);
      if (salon && (String(salon.creator_id) === String(req.user.id) || String(salon.creatorId) === String(req.user.id))) {
        isSalonAdminOrCreator = true;
      } else {
        const members = await db.getSalonMembers(msg.receiver_id);
        const currentMember = members && members.find(m => String(m.id) === String(req.user.id));
        if (currentMember && (currentMember.role === 'admin' || currentMember.role === 'creator')) {
          isSalonAdminOrCreator = true;
        }
      }
    }

    if (!isSender && !isAdmin && !isSalonAdminOrCreator) {
      return res.status(403).json({ error: 'Action non autorisée.' });
    }

    if (msg.channel_type === 'salon') {
      await db.softDeleteMessage(messageId, 'all', req.user.id);
      io.to(`salon_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
      return res.json({ success: true, message: 'Message supprimé du salon.' });
    }

    const receiver = msg.receiver_id ? await db.getUserById(msg.receiver_id) : null;
    const isReceiverAdmin = receiver && receiver.role === 'admin';

    if (isAdmin) {
      await db.softDeleteMessage(messageId, 'all', req.user.id);
      io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'all' });
      if (msg.receiver_id) {
        io.to(`user_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
      }
      return res.json({ success: true, message: 'Message supprimé partout.' });
    } else if (isReceiverAdmin) {
      await db.softDeleteMessage(messageId, 'sender_only', req.user.id);
      io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'sender_only' });
      io.to(`user_${msg.receiver_id}`).emit('message_audit_update', {
        messageId,
        status: 'deleted_by_sender',
        deletedBy: req.user.displayName || req.user.username
      });
      return res.json({ success: true, message: 'Message supprimé de votre fil.' });
    } else {
      await db.softDeleteMessage(messageId, 'all', req.user.id);
      io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'all' });
      if (msg.receiver_id) {
        io.to(`user_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
      }
      return res.json({ success: true, message: 'Message supprimé.' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10b-bis. Clear entire direct / salon / support conversation (Option A)
app.post('/api/messages/clear-conversation', authenticateToken, async (req, res) => {
  try {
    const { contactId, salonId, supportId } = req.body || {};
    if (supportId) {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Action réservée aux administrateurs.' });
      }
      await db.clearSupportMessages(supportId, req.user.id);
      io.to(`support_${supportId}`).emit('conversation_cleared', { supportId });
      io.emit('support_conversation_cleared', { supportId });
      return res.json({ success: true, message: 'Ticket SOS et messages effacés avec succès.' });
    } else if (contactId) {
      await db.clearDirectMessages(req.user.id, contactId);
      io.to(`user_${req.user.id}`).emit('conversation_cleared', { contactId });
      io.to(`user_${contactId}`).emit('conversation_cleared', { contactId: req.user.id });
      return res.json({ success: true, message: 'Discussion effacée avec succès.' });
    } else if (salonId) {
      const isAllowed = await db.isSalonAdmin(salonId, req.user.id);
      if (isAllowed) {
        await db.run(
          `UPDATE messages SET deleted_scope = 'all', deleted_by = ?, deleted_at = CURRENT_TIMESTAMP WHERE channel_type = 'salon' AND receiver_id = ?`,
          [req.user.id, salonId]
        );
        io.to(`salon_${salonId}`).emit('conversation_cleared', { salonId });
        return res.json({ success: true, message: 'Salon effacé avec succès.' });
      }
      return res.status(403).json({ error: 'Seul un administrateur ou créateur du salon peut effacer les messages.' });
    }
    return res.status(400).json({ error: 'Paramètre contactId, salonId ou supportId manquant.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10c. Edit Message REST Endpoint
app.patch('/api/messages/:messageId', authenticateToken, async (req, res) => {
  try {
    const { messageId } = req.params;
    const { newContent } = req.body || {};
    if (!newContent || typeof newContent !== 'string' || !newContent.trim()) {
      return res.status(400).json({ error: 'Nouveau contenu requis.' });
    }

    const updatedMsg = await db.editMessage(messageId, req.user.id, newContent.trim());
    const payload = {
      messageId: updatedMsg.id,
      id: updatedMsg.id,
      newContent: updatedMsg.content,
      content: updatedMsg.content,
      sender_id: updatedMsg.sender_id,
      receiver_id: updatedMsg.receiver_id,
      isEdited: 1,
      is_edited: 1,
      editedAt: updatedMsg.edited_at,
      edited_at: updatedMsg.edited_at,
      timestamp: updatedMsg.timestamp
    };

    if (updatedMsg.channel_type === 'salon') {
      io.to(`salon_${updatedMsg.receiver_id}`).emit('message_edited', payload);
    } else {
      io.to(`user_${updatedMsg.sender_id}`).emit('message_edited', payload);
      if (updatedMsg.receiver_id) {
        io.to(`user_${updatedMsg.receiver_id}`).emit('message_edited', payload);
      }
    }

    return res.json({ success: true, message: updatedMsg });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// Dual-Transport: HTTP REST Fallback for sending messages (for mobile networks that block/throttle WebSockets)
app.post('/api/messages', authenticateToken, async (req, res) => {
  try {
    const senderId = req.user.id;
    const senderName = req.user.displayName || req.user.username;
    const { receiverId, salonId, content, replyTo, id, contextData } = req.body;

    if (salonId) {
      const result = await processAndDeliverSalonMessage(senderId, senderName, {
        salonId,
        id,
        content,
        replyTo,
        contextData
      });
      if (result.error) return res.status(result.status || 400).json({ error: result.error });
      try {
        await db.markSalonMessagesAsRead(salonId, senderId);
        io.to(`salon_${salonId}`).emit('salon_messages_read', { salonId, readerId: senderId });
      } catch (e) { }
      return res.json({ success: true, message: result.messageRecord });
    }

    if (!receiverId) {
      return res.status(400).json({ error: 'receiverId ou salonId manquant' });
    }

    const result = await processAndDeliverPrivateMessage(senderId, senderName, {
      receiverId,
      id,
      content,
      replyTo
    });

    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    try {
      await db.markMessagesAsRead(senderId, receiverId);
      io.to(`user_${receiverId}`).emit('messages_read_by_recipient', { readerId: senderId });
    } catch (e) { }
    return res.json({ success: true, message: result.messageRecord });
  } catch (err) {
    console.error('[-] Error in POST /api/messages:', err);
    return res.status(500).json({ error: 'Erreur serveur lors de l\'envoi du message' });
  }
});

// HTTP Endpoint for marking messages as read (used by Notification actions and offline sync)
app.post('/api/messages/mark-read', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const { contactId, salonId } = req.body || {};
    if (contactId) {
      await db.markMessagesAsRead(currentUserId, contactId);
      io.to(`user_${contactId}`).emit('messages_read_by_recipient', { readerId: currentUserId });
      syncUserReadAndDismiss(currentUserId, { contactId });
    } else if (salonId) {
      await db.markSalonMessagesAsRead(salonId, currentUserId);
      const currentUserName = req.user.displayName || req.user.username || 'Membre';
      io.to(`salon_${salonId}`).emit('salon_messages_read', {
        salonId,
        readerId: currentUserId,
        readerName: currentUserName
      });
      syncUserReadAndDismiss(currentUserId, { salonId });
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('[-] Error in POST /api/messages/mark-read:', err);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});


// 10. Direct / Support Message History Routes (Strictly Scoped)
app.get('/api/history/support', authenticateSupportOrUser, async (req, res) => {
  try {
    let { senderId, limit, before } = req.query;
    // Non-admin can only access their own support messages
    if (req.user.role !== 'admin') {
      senderId = req.user.id;
    }
    if (!senderId || senderId === 'undefined' || senderId === 'null' || String(senderId).trim() === '') {
      return res.json({ messages: [] });
    }
    await db.markSupportMessagesAsRead(senderId);
    io.to(`support_${senderId}`).emit('support_read_receipt', { senderId });
    io.to('admin_room').emit('support_read_receipt', { senderId });
    const messages = await db.getMessages({
      channelType: 'support',
      limit: limit || 20,
      before: before || null,
      senderId
    });
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/history/:channel', authenticateToken, async (req, res) => {
  try {
    const { channel } = req.params;
    if (channel === 'support') {
      const senderId = (req.user.role === 'admin' && req.query.senderId) ? req.query.senderId : req.user.id;
      const messages = await db.getMessages({
        channelType: 'support',
        limit: 100,
        senderId
      });
      return res.json({ messages });
    } else if (channel === 'private') {
      const { targetUserId } = req.query;
      if (!targetUserId) {
        return res.status(400).json({ error: 'targetUserId requis pour consulter un canal privé' });
      }
      const messages = await db.getDirectMessages(req.user.id, targetUserId, req.user.role, 100);
      return res.json({ messages });
    }
    return res.status(400).json({ error: 'Canal non autorisé' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ephemeral Dynamic WebRTC ICE / Coturn Credentials Endpoint (Secure HMAC SHA-1)
app.get('/api/webrtc/ice-servers', authenticateToken, (req, res) => {
  try {
    const turnSecret = process.env.COTURN_AUTH_SECRET || 'DigiComTurnSecret2026';
    const ttl = 24 * 3600; // 24 hours validity
    const expiry = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expiry}:${req.user.username || req.user.id}`;
    const hmac = crypto.createHmac('sha1', turnSecret);
    hmac.update(username);
    const credential = hmac.digest('base64');

    const iceServers = [
      {
        urls: [
          'stun:chat.digiroys.app:3478',
          'stun:stun.l.google.com:19302'
        ]
      },
      {
        urls: ['turn:chat.digiroys.app:3478?transport=udp'],
        username: username,
        credential: credential
      },
      {
        urls: ['turn:chat.digiroys.app:3478?transport=tcp'],
        username: username,
        credential: credential
      },
      {
        urls: ['turns:chat.digiroys.app:5349?transport=tcp'],
        username: username,
        credential: credential
      }
    ];

    res.json({ success: true, iceServers });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 11. Support Conversations Summary (Admin only)
app.get('/api/support/conversations', authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Accès réservé aux administrateurs.' });
    }
    const conversations = await db.getSupportConversations();
    res.json({ conversations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 11b. Public Guest Support Token (RebOnly & External Site Widgets)
app.all('/api/support/guest-token', (req, res) => {
  try {
    const rawId = (req.body && req.body.guestId) || (req.query && req.query.guestId) || '';
    const rawName = (req.body && req.body.guestName) || (req.query && req.query.guestName) || '';

    const guestId = rawId ? String(rawId).trim().substring(0, 64) : ('student_' + Math.random().toString(36).substring(2, 8));
    const guestName = rawName ? String(rawName).trim().substring(0, 64) : 'Visiteur';

    const token = jwt.sign(
      { sub: guestId, name: guestName, scope: 'guest_support' },
      SOS_WIDGET_SECRET || JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      success: true,
      token,
      guestId,
      guestName
    });
  } catch (err) {
    console.error('[-] Error generating guest support token:', err);
    res.status(500).json({ error: 'Impossible de générer le jeton invité.' });
  }
});

// 11c. Public Guest Support Message (Direct from Landing Page without account)
app.post('/api/support/guest-message', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    if (isRateLimited(`guest_support_${clientIp}`, 15, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop de messages envoyés. Veuillez patienter un instant.' });
    }

    const { name, message, contact, senderId: reqSenderId, courseTitle, pageUrl } = req.body || {};
    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: 'Veuillez saisir votre message.' });
    }

    const cleanName = (name && String(name).trim()) ? String(name).trim().substring(0, 50) : 'Visiteur';
    const cleanMessage = String(message).trim().substring(0, 2000);
    const cleanContact = (contact && String(contact).trim()) ? String(contact).trim().substring(0, 100) : '';

    const msgId = 'sos_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
    const senderId = (reqSenderId && String(reqSenderId).trim()) ? String(reqSenderId).trim().substring(0, 64) : ('guest_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5));

    const messageRecord = {
      id: msgId,
      channelType: 'support',
      senderId: senderId,
      senderName: cleanName,
      receiverId: 'admin',
      content: cleanContact ? `${cleanMessage}\n\n[Contact fourni : ${cleanContact}]` : cleanMessage,
      contextData: { source: 'landing_widget', ip: clientIp, contact: cleanContact, courseTitle: courseTitle || '', pageUrl: pageUrl || '' },
      is_read: 0,
      timestamp: new Date().toISOString()
    };

    if (db.saveMessage) {
      await db.saveMessage(messageRecord);
    }

    // Emit to Admin via Socket.IO
    if (typeof io !== 'undefined' && io) {
      io.to('admin_room').emit('support_message', messageRecord);
    }

    // Web Push to Admin
    if (typeof pushService !== 'undefined' && pushService.sendNotificationToAdmin) {
      pushService.sendNotificationToAdmin({
        title: `Assistance DigiCom - ${cleanName}`,
        body: cleanMessage,
        icon: '/img/logos_notif.png',
        badge: '/img/badge-72.png',
        tag: `support-${senderId}`,
        data: {
          url: `/?channel=support&sender=${senderId}&msg=${msgId}`,
          channel: 'support',
          senderId: senderId,
          messageId: msgId
        }
      });
    }

    // Send Telegram Alert to Admin
    try {
      const { sendTelegramAlert } = require('./telegram-notifier');
      const safeText = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const textLines = [
        '💬 <b>[DigiCom] Nouveau message d\'assistance (Landing Page)</b>',
        '',
        `👤 <b>Nom :</b> ${safeText(cleanName)}`,
        cleanContact ? `📞 <b>Contact :</b> ${safeText(cleanContact)}` : '',
        `📝 <b>Message :</b>\n${safeText(cleanMessage)}`,
        '',
        `⏱️ <i>Reçu à ${new Date().toLocaleTimeString('fr-FR', { timeZone: 'Africa/Porto-Novo' })}</i>`
      ].filter(Boolean).join('\n');

      await sendTelegramAlert(textLines);
    } catch (telegramErr) {
      console.warn('[-] Telegram guest support alert error:', telegramErr.message);
    }

    res.json({
      success: true,
      message: 'Votre message a été transmis avec succès à l\'équipe DigiCom !'
    });
  } catch (err) {
    console.error('[-] Error handling guest support message:', err);
    res.status(500).json({ error: 'Une erreur est survenue lors de l\'envoi.' });
  }
});

// 11c. Public Reviews & Ratings API
app.get('/avis', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'avis.html'));
});

app.get('/api/reviews', async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const [reviews, stats] = await Promise.all([
      db.getApprovedReviews ? db.getApprovedReviews(limit) : [],
      db.getReviewsStats ? db.getReviewsStats() : { count: 0, average: 5.0 }
    ]);

    res.json({
      success: true,
      count: stats.count,
      average: stats.average,
      reviews: reviews || []
    });
  } catch (err) {
    console.error('[-] Error fetching reviews:', err);
    res.status(500).json({ success: false, error: 'Impossible de récupérer les avis.' });
  }
});

app.post('/api/reviews', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    if (isRateLimited(`reviews_${clientIp}`, 3, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Trop d\'avis soumis. Veuillez patienter quelques minutes.' });
    }

    const { name, role, rating, comment, website } = req.body || {};

    // Anti-bot honeypot check
    if (website && String(website).trim().length > 0) {
      return res.json({ success: true, message: 'Merci pour votre retour !' });
    }

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Veuillez renseigner votre nom ou pseudonyme.' });
    }

    if (!comment || !String(comment).trim() || String(comment).trim().length < 5) {
      return res.status(400).json({ error: 'Veuillez écrire un avis d\'au moins 5 caractères.' });
    }

    const numericRating = Math.max(1, Math.min(5, parseInt(rating, 10) || 5));
    const cleanName = String(name).trim().substring(0, 80);
    const cleanRole = role ? String(role).trim().substring(0, 80) : '';
    const cleanComment = String(comment).trim().substring(0, 1000);

    let saved = null;
    if (db.createReview) {
      saved = await db.createReview({
        name: cleanName,
        role: cleanRole,
        rating: numericRating,
        comment: cleanComment,
        ip_address: clientIp,
        is_approved: 1
      });
    }

    // Alerte Telegram optionnelle à l'administrateur
    try {
      const { sendTelegramAlert } = require('./telegram-notifier');
      const safeText = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const textLines = [
        '<b>[DigiCom] Nouvel avis utilisateur reçu</b>',
        '',
        `<b>Auteur :</b> ${safeText(cleanName)}${cleanRole ? ' (' + safeText(cleanRole) + ')' : ''}`,
        `<b>Note :</b> ${numericRating} / 5`,
        `<b>Avis :</b>\n${safeText(cleanComment)}`,
        '',
        `<i>Enregistré le ${new Date().toLocaleDateString('fr-FR')}</i>`
      ].join('\n');
      await sendTelegramAlert(textLines);
    } catch (tErr) {
      // Ignorer silencieusement si Telegram indisponible
    }

    res.json({
      success: true,
      message: 'Votre avis a été publié avec succès ! Merci de votre confiance.',
      review: saved
    });
  } catch (err) {
    console.error('[-] Error submitting review:', err);
    res.status(500).json({ error: 'Une erreur est survenue lors de l\'enregistrement de votre avis.' });
  }
});

// 12. Test Push Notification (suppressed automatic self-test spam; requires explicit forceAdminTest)
app.post('/api/test-notification', authenticateToken, async (req, res) => {
  try {
    if (!req.body || req.body.forceAdminTest !== true) {
      return res.json({ success: true, suppressed: true });
    }
    const result = await pushService.sendNotificationToUser(req.user.id, {
      title: 'DigiCom - Test de notification',
      body: 'Félicitations ! Vos notifications DigiCom fonctionnent parfaitement.',
      icon: '/img/logos_notif.png',
      data: { url: '/' }
    });
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 13. File & Media Upload Endpoint (Authenticated & Extension-Restricted)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    let ext = (path.extname(file.originalname || '') || '').toLowerCase();
    if (!ext) {
      ext = inferShareFileExtension(file);
      file.originalname = (file.originalname || 'fichier') + ext;
    }
    const safeBase = path.basename(file.originalname, path.extname(file.originalname)).replace(/[^a-zA-Z0-9_-]/g, '_');
    const uniqueName = Date.now() + '_' + (safeBase.substring(0, 20) || 'file') + ext;
    cb(null, uniqueName);
  }
});

const ALLOWED_UPLOAD_TYPES = {
  // Images (Max 15MB)
  '.jpg': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },
  '.jpeg': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },
  '.png': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },
  '.webp': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },
  '.gif': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },
  '.bmp': { type: 'image', maxSize: 15 * 1024 * 1024, label: 'Image (15 Mo max)' },

  // Audio & Vocaux (Max 25MB)
  '.mp3': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.wav': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.ogg': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.m4a': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.aac': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.opus': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },
  '.weba': { type: 'audio', maxSize: 25 * 1024 * 1024, label: 'Audio (25 Mo max)' },

  // Documents & Archives de travail (Max 35MB)
  '.pdf': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Document PDF (35 Mo max)' },
  '.txt': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Fichier texte (35 Mo max)' },
  '.csv': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Fichier CSV (35 Mo max)' },
  '.doc': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Document Word (35 Mo max)' },
  '.docx': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Document Word (35 Mo max)' },
  '.xls': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Tableur Excel (35 Mo max)' },
  '.xlsx': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Tableur Excel (35 Mo max)' },
  '.ppt': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Présentation PPT (35 Mo max)' },
  '.pptx': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Présentation PPT (35 Mo max)' },
  '.odt': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Document OpenDocument (35 Mo max)' },
  '.ods': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Tableur OpenDocument (35 Mo max)' },
  '.zip': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Archive ZIP (35 Mo max)' },
  '.rar': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Archive RAR (35 Mo max)' },
  '.7z': { type: 'document', maxSize: 35 * 1024 * 1024, label: 'Archive 7Z (35 Mo max)' },

  // Vidéos (Max 60MB)
  '.mp4': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo MP4 (60 Mo max)' },
  '.m4v': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo M4V (60 Mo max)' },
  '.3gp': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo 3GP (60 Mo max)' },
  '.3gpp': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo 3GP (60 Mo max)' },
  '.webm': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo WebM (60 Mo max)' },
  '.mov': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo MOV (60 Mo max)' },
  '.mkv': { type: 'video', maxSize: 60 * 1024 * 1024, label: 'Vidéo MKV (60 Mo max)' }
};

const DANGEROUS_EXT_PATTERN = /\.(php[0-9]?|phtml|phar|sh|bash|exe|bat|cmd|js|mjs|vbs|vbe|wsf|ps1|scr|dll|iso|jar|cgi|pl|jsp|asp|aspx|shtml|hta)(\.|$)/i;

function findWebmEbmlOffset(buffer, bytesRead) {
  const limit = Math.min(bytesRead - 3, 48);
  for (let i = 0; i < limit; i++) {
    if (buffer[i] === 0x1A && buffer[i + 1] === 0x45 && buffer[i + 2] === 0xDF && buffer[i + 3] === 0xA3) {
      // Only allow leading 0x00 or duplicate 0x1A padding bytes before EBML magic
      let cleanPrefix = true;
      for (let j = 0; j < i; j++) {
        if (buffer[j] !== 0x00 && buffer[j] !== 0x1A) {
          cleanPrefix = false;
          break;
        }
      }
      if (cleanPrefix) return i;
    }
  }
  return -1;
}

function detectTrueMediaContainer(filePath, isVoiceOrAudioHint = false) {
  try {
    const buffer = Buffer.alloc(64);
    const fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buffer, 0, 64, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return null;

    if (findWebmEbmlOffset(buffer, bytesRead) >= 0) {
      return { ext: '.webm', mime: isVoiceOrAudioHint ? 'audio/webm' : 'video/webm' };
    }
    if (buffer.toString('ascii', 0, 4) === 'OggS') {
      return { ext: '.ogg', mime: 'audio/ogg' };
    }
    if (bytesRead >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') {
      return { ext: '.wav', mime: 'audio/wav' };
    }
    if (bytesRead >= 8) {
      const boxType = buffer.toString('ascii', 4, 8);
      if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'mdat' || boxType === 'free' || boxType === 'wide') {
        const brand = bytesRead >= 12 ? buffer.toString('ascii', 8, 12).toLowerCase() : '';
        if (isVoiceOrAudioHint || brand === 'm4a ' || brand === 'm4b ') {
          return { ext: '.m4a', mime: 'audio/mp4' };
        }
        if (brand.startsWith('3gp')) {
          return { ext: '.3gp', mime: 'video/3gpp' };
        }
        if (brand === 'qt  ') {
          return { ext: '.mov', mime: 'video/quicktime' };
        }
        return { ext: '.mp4', mime: 'video/mp4' };
      }
    }
    if (buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xFF && (buffer[1] & 0xE0) === 0xE0)) {
      return { ext: '.mp3', mime: 'audio/mpeg' };
    }
    return null;
  } catch (e) {
    return null;
  }
}

function verifyFileMagicBytes(filePath, ext) {
  try {
    const buffer = Buffer.alloc(64);
    const fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buffer, 0, 64, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return false;

    if (ext === '.jpg' || ext === '.jpeg') {
      return buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    }
    if (ext === '.png') {
      return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
    }
    if (ext === '.gif') {
      return buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46;
    }
    if (ext === '.webp') {
      return bytesRead >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    }
    if (ext === '.pdf') {
      return buffer.toString('ascii', 0, 4) === '%PDF';
    }
    if (ext === '.webm' || ext === '.weba' || ext === '.mkv') {
      return findWebmEbmlOffset(buffer, bytesRead) >= 0;
    }
    return true;
  } catch (e) {
    return false;
  }
}

const upload = multer({
  storage: storage,
  limits: { fileSize: 60 * 1024 * 1024 }, // 60MB hard maximum
  fileFilter: (req, file, cb) => {
    const originalName = file.originalname || '';
    let ext = (path.extname(originalName) || '').toLowerCase();
    if (!ext) {
      ext = inferShareFileExtension(file);
      if (ext) {
        file.originalname = (originalName || 'fichier') + ext;
      }
    }

    // 1. Double extension & dangerous keyword block
    if (DANGEROUS_EXT_PATTERN.test(originalName)) {
      return cb(new Error('Extension de fichier dangereuse ou suspecte détectée. Envoi refusé.'));
    }

    // 2. Strict Allowlist check
    if (!ext || !ALLOWED_UPLOAD_TYPES[ext]) {
      return cb(new Error(`Format de fichier (${ext || 'inconnu'}) non autorisé. DigiCom accepte uniquement les images, audios, vidéos et documents usuels.`));
    }

    cb(null, true);
  }
});

app.post('/api/upload', authenticateSupportOrUser, (req, res, next) => {
  const clientIp = getClientIp(req);
  const userId = req.user ? req.user.id : 'anon';
  const userRole = req.user ? req.user.role : 'user';

  // Rate Limiting: 6/min for guest_support, 15/min for users, 35/min for admins
  const maxUploads = userRole === 'admin' ? 35 : (userRole === 'guest_support' ? 6 : 15);
  if (isRateLimited(`upload_usr_${userId}`, maxUploads, 60 * 1000) ||
    isRateLimited(`upload_ip_${clientIp}`, maxUploads * 2, 60 * 1000)) {
    return res.status(429).json({
      error: 'Trop d\'envois de fichiers en peu de temps. Veuillez patienter une minute avant de réessayer.'
    });
  }

  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Aucun fichier fourni' });
    }
    if (!req.file.size || req.file.size < 32) {
      try { fs.unlinkSync(req.file.path); } catch (e) { }
      return res.status(400).json({
        error: 'L\'enregistrement ou le fichier est vide. Maintenez la note vocale au moins 1 seconde.'
      });
    }

    let ext = (path.extname(req.file.originalname) || '').toLowerCase();
    let typeConfig = ALLOWED_UPLOAD_TYPES[ext];
    const isVoiceHint = /voice_/i.test(req.file.originalname || '') || (req.file.mimetype && req.file.mimetype.startsWith('audio/'));

    // Auto-heal Android WebView / Samsung MediaRecorder container mismatch (e.g. OGG, MP4/M4A, 3GP or WAV sent with .webm name)
    if (!verifyFileMagicBytes(req.file.path, ext)) {
      const detectedMedia = detectTrueMediaContainer(req.file.path, isVoiceHint);
      const detectedImagePdf = !detectedMedia ? detectMagicBytesExtension(req.file.path) : null;
      const realExt = detectedMedia ? detectedMedia.ext : detectedImagePdf;

      if (realExt && ALLOWED_UPLOAD_TYPES[realExt]) {
        const newFilename = req.file.filename.replace(/\.[^.]+$/, '') + realExt;
        const newPath = path.join(uploadsDir, newFilename);
        try {
          fs.renameSync(req.file.path, newPath);
          logger.info('UPLOAD', `Auto-corrected uploaded media extension ${ext} -> ${realExt}: ${newFilename}`);
          req.file.path = newPath;
          req.file.filename = newFilename;
          req.file.originalname = (req.file.originalname || 'fichier').replace(/\.[^.]+$/, '') + realExt;
          if (detectedMedia && detectedMedia.mime) {
            req.file.mimetype = detectedMedia.mime;
          }
          ext = realExt;
          typeConfig = ALLOWED_UPLOAD_TYPES[ext];
        } catch (renameErr) { }
      }
    }

    // 1. Dynamic category quota validation
    if (typeConfig && req.file.size > typeConfig.maxSize) {
      try { fs.unlinkSync(req.file.path); } catch (e) { }
      const maxMB = Math.round(typeConfig.maxSize / (1024 * 1024));
      return res.status(400).json({
        error: `Fichier trop volumineux. La limite maximale pour ce type (${typeConfig.label}) est de ${maxMB} Mo.`
      });
    }

    // 2. File integrity & Magic Bytes signature check (Anti-Spoofing)
    if (!verifyFileMagicBytes(req.file.path, ext)) {
      try { fs.unlinkSync(req.file.path); } catch (e) { }
      return res.status(400).json({
        error: 'Signature de fichier invalide. Le contenu du fichier ne correspond pas à son extension.'
      });
    }

    // Auto-repair leading 0x00 / duplicate 0x1A header byte glitch from Chromium/Android MediaRecorder
    if (ext === '.webm' || ext === '.weba') {
      try {
        const headerBuf = Buffer.alloc(64);
        const fd = fs.openSync(req.file.path, 'r');
        const bytesRead = fs.readSync(fd, headerBuf, 0, 64, 0);
        fs.closeSync(fd);
        const ebmlOffset = findWebmEbmlOffset(headerBuf, bytesRead);
        if (ebmlOffset > 0) {
          const rawBuf = fs.readFileSync(req.file.path);
          fs.writeFileSync(req.file.path, rawBuf.subarray(ebmlOffset));
          req.file.size = rawBuf.length - ebmlOffset;
          logger.info('UPLOAD', `Auto-repaired ${ebmlOffset}-byte prefix before EBML header in WebM: ${req.file.filename}`);
        }
      } catch (e) { }
    }

    // Guest support strict restrictions (photos & voice notes only, max 10MB)
    if (userRole === 'guest_support') {
      const allowedGuestExts = ['.jpg', '.jpeg', '.png', '.webp', '.webm', '.ogg', '.mp3', '.m4a', '.wav', '.pdf'];
      if (!allowedGuestExts.includes(ext)) {
        try { fs.unlinkSync(req.file.path); } catch (e) { }
        return res.status(400).json({
          error: 'Type de fichier non autorisé pour le support. Seules les images, notes vocales et PDF sont acceptés.'
        });
      }
      if (req.file.size > 10 * 1024 * 1024) {
        try { fs.unlinkSync(req.file.path); } catch (e) { }
        return res.status(400).json({
          error: 'Fichier trop volumineux. La limite maximale pour le support est de 10 Mo.'
        });
      }
    }

    const fileUrl = '/uploads/' + req.file.filename;
    syncFileToRemoteStorage(req.file.path);
    res.json({
      success: true,
      url: fileUrl,
      fileName: req.file.originalname,
      fileSize: req.file.size,
      mimeType: req.file.mimetype,
      fileCategory: typeConfig ? typeConfig.type : 'generic'
    });
  });
});

// Native / Web Share Target Support (TWA Native Stage + Web Share Target Fallback)
const MIME_TO_SHARE_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/x-m4v': '.m4v',
  'video/3gpp': '.3gp',
  'video/3gpp2': '.3gp',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/3gpp': '.m4a',
  'audio/aac': '.aac',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/webm': '.weba',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx'
};

function inferShareFileExtension(file) {
  const originalName = (file && file.originalname) ? String(file.originalname) : '';
  let ext = (path.extname(originalName) || '').toLowerCase();
  if (ext && ALLOWED_UPLOAD_TYPES[ext]) {
    return ext;
  }
  const mime = ((file && file.mimetype) ? String(file.mimetype) : '').toLowerCase().split(';')[0].trim();
  if (mime && MIME_TO_SHARE_EXT[mime]) {
    return MIME_TO_SHARE_EXT[mime];
  }
  if (mime.startsWith('image/')) return '.jpg';
  if (mime.startsWith('video/')) return '.mp4';
  if (mime.startsWith('audio/')) return '.mp3';
  return ext || '.jpg';
}

function detectMagicBytesExtension(filePath) {
  try {
    const buffer = Buffer.alloc(12);
    const fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return null;
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return '.jpg';
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return '.png';
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return '.gif';
    if (bytesRead >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return '.webp';
    if (buffer.toString('ascii', 0, 4) === '%PDF') return '.pdf';
    return null;
  } catch (e) {
    return null;
  }
}

const shareStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    const ext = inferShareFileExtension(file);
    file._inferredExt = ext;
    const rawExt = path.extname(file.originalname || '');
    const rawBase = path.basename(file.originalname || 'partage', rawExt).replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeBase = rawBase.substring(0, 24) || 'partage';
    if (!rawExt) {
      file.originalname = safeBase + ext;
    }
    const uniqueName = Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '_' + safeBase + ext;
    cb(null, uniqueName);
  }
});

const shareUpload = multer({
  storage: shareStorage,
  limits: { files: 5, fileSize: 60 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const originalName = file.originalname || '';
    if (DANGEROUS_EXT_PATTERN.test(originalName)) {
      return cb(new Error('Extension de fichier dangereuse détectée.'));
    }
    const ext = inferShareFileExtension(file);
    if (!ext || !ALLOWED_UPLOAD_TYPES[ext]) {
      return cb(new Error('Format de fichier non autorisé.'));
    }
    cb(null, true);
  }
});

const pendingNativeSharesByIp = new Map();
const PENDING_SHARE_TTL_MS = 120 * 1000;

function cleanupExpiredNativeShares() {
  const now = Date.now();
  for (const [ip, entry] of pendingNativeSharesByIp.entries()) {
    if (!entry || (now - entry.createdAt) > PENDING_SHARE_TTL_MS) {
      pendingNativeSharesByIp.delete(ip);
    }
  }
}

function processIncomingShareFilesAndFields(req, err) {
  const title = (req.body && req.body.title) ? String(req.body.title).trim() : '';
  let text = (req.body && req.body.text) ? String(req.body.text).trim() : '';
  let url = (req.body && req.body.url) ? String(req.body.url).trim() : '';
  if (!url && text) {
    const urlMatch = text.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      url = urlMatch[0];
    }
  }
  const files = [];

  if (!err && Array.isArray(req.files)) {
    for (const f of req.files) {
      let ext = (f._inferredExt || path.extname(f.filename || f.originalname || '') || '').toLowerCase();
      let filePath = f.path;
      let filename = f.filename;

      // Auto-correct extension if magic bytes reveal a different valid image/PDF format (common on Android ContentProviders)
      if (!verifyFileMagicBytes(filePath, ext)) {
        const magicExt = detectMagicBytesExtension(filePath);
        if (magicExt && ALLOWED_UPLOAD_TYPES[magicExt]) {
          const newFilename = filename.replace(/\.[^.]+$/, '') + magicExt;
          const newPath = path.join(uploadsDir, newFilename);
          try {
            fs.renameSync(filePath, newPath);
            filePath = newPath;
            filename = newFilename;
            ext = magicExt;
          } catch (renameErr) { }
        }
      }

      if (ALLOWED_UPLOAD_TYPES[ext] && verifyFileMagicBytes(filePath, ext)) {
        syncFileToRemoteStorage(filePath);
        let mimeType = f.mimetype || 'application/octet-stream';
        if (mimeType === 'application/octet-stream' || mimeType.endsWith('/*')) {
          if (ext === '.jpg' || ext === '.jpeg') mimeType = 'image/jpeg';
          else if (ext === '.png') mimeType = 'image/png';
          else if (ext === '.webp') mimeType = 'image/webp';
          else if (ext === '.gif') mimeType = 'image/gif';
          else if (ext === '.pdf') mimeType = 'application/pdf';
          else if (ext === '.mp4') mimeType = 'video/mp4';
          else if (ext === '.mp3') mimeType = 'audio/mpeg';
        }
        let displayName = f.originalname || filename;
        if (!path.extname(displayName)) {
          displayName += ext;
        }
        files.push({
          url: '/uploads/' + filename,
          name: displayName,
          type: mimeType,
          size: f.size
        });
      } else {
        try { fs.unlinkSync(filePath); } catch (e) { }
      }
    }
  }

  const shareId = 'sh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const shareObj = { id: shareId, title, text, url, files };
  const sp = Buffer.from(JSON.stringify(shareObj)).toString('base64url');

  if (files.length > 0 || title || text || url) {
    cleanupExpiredNativeShares();
    const clientIp = getClientIp(req);
    pendingNativeSharesByIp.set(clientIp, {
      id: shareId,
      sp,
      createdAt: Date.now()
    });
  }

  return { shareId, sp, files, title, text, url };
}

app.post('/share-target', (req, res) => {
  shareUpload.any()(req, res, (err) => {
    try {
      const { sp } = processIncomingShareFilesAndFields(req, err);
      return res.redirect(303, `/?shared=1&twa=1&sp=${encodeURIComponent(sp)}`);
    } catch (e) {
      return res.redirect(303, '/?shared=1&twa=1');
    }
  });
});

app.post('/api/native-share-stage', (req, res) => {
  shareUpload.any()(req, res, (err) => {
    try {
      const { shareId, sp, files } = processIncomingShareFilesAndFields(req, err);
      return res.json({ success: true, id: shareId, sp, filesCount: files.length });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  });
});

app.get('/api/native-share-pending', (req, res) => {
  cleanupExpiredNativeShares();
  const clientIp = getClientIp(req);
  let entry = pendingNativeSharesByIp.get(clientIp);
  let matchedKey = clientIp;
  if (!entry && pendingNativeSharesByIp.size > 0) {
    const now = Date.now();
    for (const [ip, item] of pendingNativeSharesByIp.entries()) {
      if (item && (now - item.createdAt) <= 45000) {
        const ipPrefix = clientIp.split('.').slice(0, 3).join('.');
        if (ip.startsWith(ipPrefix) || pendingNativeSharesByIp.size === 1) {
          entry = item;
          matchedKey = ip;
          break;
        }
      }
    }
  }
  if (!entry) {
    return res.json({ pending: false });
  }
  pendingNativeSharesByIp.delete(matchedKey);
  return res.json({
    pending: true,
    id: entry.id,
    sp: entry.sp
  });
});

app.post('/api/native-share-consume', (req, res) => {
  cleanupExpiredNativeShares();
  const clientIp = getClientIp(req);
  const entry = pendingNativeSharesByIp.get(clientIp);
  if (entry) {
    pendingNativeSharesByIp.delete(clientIp);
  }
  return res.json({ success: true });
});

// 13b. User & Salon Avatar Management
const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase();
    const safeBase = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    const uniqueName = 'avatar_' + Date.now() + '_' + (safeBase.substring(0, 20) || 'pic') + (ext || '.webp');
    cb(null, uniqueName);
  }
});

const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase();
    const safeImageExts = ['.jpg', '.jpeg', '.png', '.webp'];
    if (!safeImageExts.includes(ext)) {
      return cb(new Error('Format d\'image non autorisé. Utilisez JPG, PNG ou WebP.'));
    }
    cb(null, true);
  }
});

app.post('/api/user/avatar', authenticateToken, (req, res) => {
  const userId = req.user ? req.user.id : 'anon';
  if (isRateLimited(`avatar_change_${userId}`, 6, 10 * 60 * 1000)) {
    return res.status(429).json({
      error: 'Trop de modifications d\'avatar en peu de temps. Veuillez patienter 10 minutes.'
    });
  }

  avatarUpload.single('avatar')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Aucune image fournie.' });
    }
    try {
      const oldUser = await db.getUserById(req.user.id);
      const oldAvatarUrl = oldUser ? oldUser.avatar_url : null;

      const fileUrl = '/uploads/' + req.file.filename;
      const updatedUser = await db.updateUserAvatar(req.user.id, fileUrl);
      syncFileToRemoteStorage(req.file.path);

      // Clean up previous avatar if it was an uploaded file
      if (oldAvatarUrl && oldAvatarUrl.startsWith('/uploads/')) {
        const oldFileName = path.basename(oldAvatarUrl);
        const oldFilePath = path.join(uploadsDir, oldFileName);
        try {
          if (fs.existsSync(oldFilePath)) fs.unlinkSync(oldFilePath);
          deleteFileFromRemoteStorage(oldFileName);
          console.log(`[+] Pruned replaced user avatar: ${oldFileName}`);
        } catch (delErr) {
          console.warn('[-] Error deleting old avatar file:', delErr.message);
        }
      }

      io.emit('user_avatar_updated', {
        userId: req.user.id,
        avatarUrl: fileUrl,
        displayName: updatedUser ? updatedUser.display_name : req.user.displayName
      });
      res.json({ success: true, avatarUrl: fileUrl, user: updatedUser });
    } catch (dbErr) {
      console.error('[-] Error updating user avatar in db:', dbErr);
      res.status(500).json({ error: 'Erreur lors de l\'enregistrement de l\'avatar.' });
    }
  });
});

app.delete('/api/user/avatar', authenticateToken, async (req, res) => {
  try {
    const oldUser = await db.getUserById(req.user.id);
    const oldAvatarUrl = oldUser ? oldUser.avatar_url : null;

    const updatedUser = await db.updateUserAvatar(req.user.id, null);

    if (oldAvatarUrl && oldAvatarUrl.startsWith('/uploads/')) {
      const oldFileName = path.basename(oldAvatarUrl);
      const oldFilePath = path.join(uploadsDir, oldFileName);
      try {
        if (fs.existsSync(oldFilePath)) fs.unlinkSync(oldFilePath);
        deleteFileFromRemoteStorage(oldFileName);
        console.log(`[+] Pruned deleted user avatar: ${oldFileName}`);
      } catch (delErr) {
        console.warn('[-] Error deleting old avatar file:', delErr.message);
      }
    }

    io.emit('user_avatar_updated', {
      userId: req.user.id,
      avatarUrl: null,
      displayName: updatedUser ? updatedUser.display_name : req.user.displayName
    });
    res.json({ success: true, user: updatedUser });
  } catch (err) {
    console.error('[-] Error deleting user avatar:', err);
    res.status(500).json({ error: err.message });
  }
});

// 13c. Salon Group Photo / Avatar Management
app.post('/api/salons/:id/avatar', authenticateToken, (req, res) => {
  const salonId = req.params.id;
  avatarUpload.single('avatar')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'Aucune image fournie.' });

    try {
      const isAllowed = await db.isSalonAdmin(salonId, req.user.id);
      if (!isAllowed) {
        return res.status(403).json({ error: 'Seul le créateur ou un administrateur du Salon peut modifier sa photo.' });
      }

      const oldSalon = await db.getSalonById(salonId);
      const oldAvatarUrl = oldSalon ? oldSalon.avatar_url : null;

      const fileUrl = '/uploads/' + req.file.filename;
      const updatedSalon = await db.updateSalonAvatar(salonId, fileUrl);
      syncFileToRemoteStorage(req.file.path);

      if (oldAvatarUrl && oldAvatarUrl.startsWith('/uploads/')) {
        const oldFileName = path.basename(oldAvatarUrl);
        const oldFilePath = path.join(uploadsDir, oldFileName);
        try {
          if (fs.existsSync(oldFilePath)) fs.unlinkSync(oldFilePath);
          deleteFileFromRemoteStorage(oldFileName);
          console.log(`[+] Pruned replaced salon avatar: ${oldFileName}`);
        } catch (delErr) {
          console.warn('[-] Error deleting old salon avatar file:', delErr.message);
        }
      }

      io.emit('salon_avatar_updated', {
        salonId,
        avatarUrl: fileUrl
      });

      res.json({ success: true, avatarUrl: fileUrl, salon: updatedSalon });
    } catch (dbErr) {
      console.error('[-] Error updating salon avatar:', dbErr);
      res.status(500).json({ error: 'Erreur lors de l\'enregistrement de la photo du Salon.' });
    }
  });
});

app.delete('/api/salons/:id/avatar', authenticateToken, async (req, res) => {
  const salonId = req.params.id;
  try {
    const isAllowed = await db.isSalonAdmin(salonId, req.user.id);
    if (!isAllowed) {
      return res.status(403).json({ error: 'Seul le créateur ou un administrateur du Salon peut modifier sa photo.' });
    }

    const oldSalon = await db.getSalonById(salonId);
    const oldAvatarUrl = oldSalon ? oldSalon.avatar_url : null;

    const updatedSalon = await db.updateSalonAvatar(salonId, null);

    if (oldAvatarUrl && oldAvatarUrl.startsWith('/uploads/')) {
      const oldFileName = path.basename(oldAvatarUrl);
      const oldFilePath = path.join(uploadsDir, oldFileName);
      try {
        if (fs.existsSync(oldFilePath)) fs.unlinkSync(oldFilePath);
        deleteFileFromRemoteStorage(oldFileName);
        console.log(`[+] Pruned deleted salon avatar: ${oldFileName}`);
      } catch (delErr) {
        console.warn('[-] Error deleting old salon avatar file:', delErr.message);
      }
    }

    io.emit('salon_avatar_updated', {
      salonId,
      avatarUrl: null
    });

    res.json({ success: true, salon: updatedSalon });
  } catch (err) {
    console.error('[-] Error deleting salon avatar:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/user/profile', authenticateToken, async (req, res) => {
  try {
    const { displayName, privacyLastSeen } = req.body || {};
    if (!displayName || !displayName.trim()) {
      return res.status(400).json({ error: 'Le nom d\'affichage ne peut pas être vide.' });
    }
    const updatedUser = await db.updateUserProfile(req.user.id, {
      displayName: displayName.trim().substring(0, 50),
      privacyLastSeen
    });
    io.emit('user_updated', {
      userId: req.user.id,
      displayName: updatedUser.display_name,
      avatarUrl: updatedUser.avatar_url,
      privacyLastSeen: updatedUser.privacy_last_seen
    });
    res.json({ success: true, user: updatedUser });
  } catch (err) {
    console.error('[-] Error updating user profile:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------- SOCKET.IO REALTIME ENGINE & DUAL-TRANSPORT HELPERS ----------------

const onlineUsers = new Map(); // userId -> Set of socketIds
const pendingCalls = new Map(); // targetUserId -> active call metadata (offer, caller info)

// Configure Push Service Active Chat Suppression (Suppress Push ONLY IF user is actively viewing this exact chat)
pushService.setActiveChatChecker((userId, senderOrSalonId) => {
  if (!userId || !senderOrSalonId) return false;
  const targetClean = String(senderOrSalonId).replace(/^admin_/, '');

  const directRoom = io.sockets.adapter.rooms.get(`active_chat_${userId}_${targetClean}`);
  if (directRoom && directRoom.size > 0) {
    return true;
  }

  const userSockets = onlineUsers.get(String(userId));
  if (!userSockets || userSockets.size === 0) return false;

  for (const sockId of userSockets) {
    const s = io.sockets.sockets.get(sockId);
    if (s && s.activeChatPartner) {
      const activePartnerClean = String(s.activeChatPartner).replace(/^admin_/, '');
      if (activePartnerClean === targetClean) {
        return true;
      }
    }
  }
  return false;
});

function syncUserReadAndDismiss(userId, { contactId = null, salonId = null, all = false } = {}) {
  if (!userId || (!contactId && !salonId && !all)) return;
  const rawUid = String(userId);
  const cleanUid = rawUid.replace(/^(user_|admin_)/, '');
  const payload = {
    contactId: contactId ? String(contactId) : null,
    salonId: salonId ? String(salonId) : null,
    all: Boolean(all),
    timestamp: Date.now()
  };

  io.to(`user_${rawUid}`).emit('sync_read_state', payload);
  if (cleanUid !== rawUid) {
    io.to(`user_${cleanUid}`).emit('sync_read_state', payload);
  }

  if (pushService && typeof pushService.dismissNotificationsForUser === 'function') {
    pushService.dismissNotificationsForUser(rawUid, payload).catch((err) => {
      console.warn('[-] Cross-device notification dismiss error:', err.message);
    });
  }
}

async function processAndDeliverPrivateMessage(senderId, senderName, data) {
  const msgId = data.id || 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
  const receiverId = data.receiverId;

  if (!receiverId) {
    logger.warn('MESSAGE', 'Missing receiverId in private_message', { senderId });
    return { error: 'receiverId manquant', status: 400 };
  }

  // Sovereign Rule: Discretion & Zero Distraction - Verify mutual contact relationship
  const isContact = await db.areUsersContacts(senderId, receiverId);
  if (!isContact) {
    const senderUser = await db.getUserById(senderId);
    const receiverUser = await db.getUserById(receiverId);
    const isSenderAdmin = senderUser && (senderUser.role === 'admin' || senderUser.role === 'superadmin');
    const isReceiverAdmin = receiverUser && (receiverUser.role === 'admin' || receiverUser.role === 'superadmin');

    if (!isSenderAdmin && !isReceiverAdmin) {
      logger.warn('SECURITY', `[REJECTED] Private message blocked: ${senderId} -> ${receiverId} (not in mutual contacts)`);
      return {
        error: 'Sécurité DigiCom : Vous ne pouvez pas envoyer de message privé à cet utilisateur sans invitation mutuelle acceptée.',
        status: 403
      };
    }
  }

  logger.info('MESSAGE', `Private message from ${senderName} (${senderId}) -> ${receiverId}`, { msgId });

  let contentToSave = data.content;
  if (data.replyTo) {
    if (typeof contentToSave === 'string') {
      try {
        const parsed = JSON.parse(contentToSave);
        parsed.replyTo = data.replyTo;
        contentToSave = parsed;
      } catch (e) {
        contentToSave = { type: 'text', text: contentToSave, replyTo: data.replyTo };
      }
    } else if (typeof contentToSave === 'object' && contentToSave !== null) {
      contentToSave.replyTo = data.replyTo;
    }
  }

  // Check if recipient currently has sender's chat window active
  const activeRoomName = `active_chat_${receiverId}_${senderId}`;
  const activeRoom = io.sockets.adapter.rooms.get(activeRoomName);
  const isRecipientActiveInChat = Boolean(activeRoom && activeRoom.size > 0);

  const messageRecord = {
    id: msgId,
    channelType: 'private',
    senderId: senderId,
    senderName: senderName || 'Membre',
    receiverId: receiverId,
    content: typeof contentToSave === 'object' ? JSON.stringify(contentToSave) : contentToSave,
    contextData: null,
    is_read: isRecipientActiveInChat ? 1 : 0,
    timestamp: new Date().toISOString()
  };

  await db.saveMessage(messageRecord);

  // Replying to a contact implicitly reads their previous incoming messages & clears notifications on sender's other devices
  try {
    await db.markMessagesAsRead(senderId, receiverId);
    io.to(`user_${receiverId}`).emit('messages_read_by_recipient', { readerId: senderId });
  } catch (e) { }
  syncUserReadAndDismiss(senderId, { contactId: receiverId });

  // Deliver to target recipient and echo back to sender's devices
  io.to(`user_${receiverId}`).emit('private_message', messageRecord);
  io.to(`user_${senderId}`).emit('private_message', messageRecord);

  if (isRecipientActiveInChat) {
    io.to(`user_${senderId}`).emit('messages_read_by_recipient', { readerId: receiverId });
  }

  const senderUser = await db.getUserById(senderId);
  let senderAvatar = (senderUser && senderUser.avatar_url) ? senderUser.avatar_url : '/img/logos_notif.png';
  if (senderAvatar.endsWith('.webp')) {
    const candidatePng = senderAvatar.replace(/\.webp$/, '.png');
    const localCandidate = path.join(uploadsDir, path.basename(candidatePng));
    if (fs.existsSync(localCandidate)) {
      senderAvatar = candidatePng;
    }
  }
  const origin = process.env.APP_URL || 'https://chat.digiroys.app';
  const absoluteSenderIcon = new URL(senderAvatar, origin).href + '?v=' + Date.now();

  let pushBody = 'Nouveau message reçu';
  let parsedContent = contentToSave;
  if (typeof contentToSave === 'string') {
    const trimmed = contentToSave.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try { parsedContent = JSON.parse(trimmed); } catch (e) { parsedContent = contentToSave; }
    }
  }
  if (typeof parsedContent === 'object' && parsedContent !== null) {
    const cap = typeof parsedContent.caption === 'string' ? parsedContent.caption.trim() : '';
    if (parsedContent.text) pushBody = parsedContent.text;
    else if (parsedContent.type === 'sticker') pushBody = parsedContent.name ? `Sticker · ${parsedContent.name}` : 'Sticker';
    else if (parsedContent.type === 'image') pushBody = cap ? `Photo · ${cap}` : 'Photo';
    else if (parsedContent.type === 'video') pushBody = cap ? `Vidéo · ${cap}` : 'Vidéo';
    else if (parsedContent.type === 'audio') pushBody = cap ? `Audio · ${cap}` : 'Message vocal';
    else if (parsedContent.type === 'file') pushBody = cap ? `Fichier · ${cap}` : (parsedContent.fileName ? `Fichier: ${parsedContent.fileName}` : 'Fichier');
  } else if (typeof contentToSave === 'string') {
    pushBody = contentToSave;
  }

  const isDirectLockedForReceiver = await db.isChatLockedForUser(receiverId, 'direct', String(senderId));
  const finalDirectPushTitle = isDirectLockedForReceiver ? 'DigiCom' : senderName;
  const finalDirectPushBody = isDirectLockedForReceiver ? 'Nouveau message (discussion verrouillée)' : pushBody;

  pushService.sendNotificationToUser(receiverId, {
    title: finalDirectPushTitle,
    body: finalDirectPushBody,
    icon: isDirectLockedForReceiver ? `${origin}/img/logos_notif.png` : absoluteSenderIcon,
    badge: `${origin}/img/badge-72.webp`,
    tag: `contact-${senderId}`,
    data: {
      url: `/?contact=${senderId}&msg=${messageRecord.id}`,
      channel: 'direct',
      senderId: senderId,
      contactId: senderId,
      senderName: isDirectLockedForReceiver ? 'DigiCom' : senderName,
      messageId: messageRecord.id,
      isLockedChat: isDirectLockedForReceiver
    }
  }, { suppressIfActiveInChat: true }).catch(err => console.error('[-] Push error for private message:', err));

  return { success: true, messageRecord };
}

async function processAndDeliverSalonMessage(senderId, senderName, data) {
  const salonId = data.salonId || data.receiverId || data.receiver_id;
  if (!salonId) return { error: 'salonId manquant', status: 400 };

  const msgId = data.id || 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);

  // Check if user is blocked in this salon
  const isBlocked = await db.isSalonMemberBlocked(salonId, senderId);
  if (isBlocked) {
    return {
      error: 'Vous avez été bloqué dans ce Salon et ne pouvez plus envoyer de messages.',
      status: 403
    };
  }

  // Check if broadcast_only (Annonces) mode is active and user is not admin
  const salonRecord = await db.getSalonById(salonId);
  if (salonRecord && salonRecord.broadcast_only) {
    const isAdmin = await db.isSalonAdmin(salonId, senderId);
    if (!isAdmin) {
      return {
        error: 'Ce Salon est en mode Annonces : seuls les administrateurs peuvent publier.',
        status: 403
      };
    }
  }

  let contentToSave = data.content;
  if (data.replyTo) {
    if (typeof contentToSave === 'string') {
      try {
        const parsed = JSON.parse(contentToSave);
        parsed.replyTo = data.replyTo;
        contentToSave = parsed;
      } catch (e) {
        contentToSave = { type: 'text', text: contentToSave, replyTo: data.replyTo };
      }
    } else if (typeof contentToSave === 'object' && contentToSave !== null) {
      contentToSave.replyTo = data.replyTo;
    }
  }

  // Deliver directly to each salon member room & send push if not actively viewing
  const salonMembers = await db.getSalonMembers(salonId);
  const activeMemberIds = [];
  for (const member of salonMembers) {
    if (member.id !== senderId) {
      const activeSalonRoom = io.sockets.adapter.rooms.get(`active_chat_${member.id}_${salonId}`);
      if (activeSalonRoom && activeSalonRoom.size > 0) {
        activeMemberIds.push(member.id);
      }
    }
  }

  const isReadByActiveMembers = activeMemberIds.length > 0;

  const messageRecord = {
    id: msgId,
    channelType: 'salon',
    senderId: senderId,
    senderName: senderName || 'Membre',
    receiverId: salonId,
    content: typeof contentToSave === 'object' ? JSON.stringify(contentToSave) : contentToSave,
    contextData: data.contextData || null,
    is_read: isReadByActiveMembers ? 1 : 0,
    read_count: activeMemberIds.length,
    timestamp: new Date().toISOString()
  };

  await db.saveMessage(messageRecord);

  // Replying in a salon implicitly marks previous salon messages as read & clears notifications on sender's other devices
  try {
    await db.markSalonMessagesAsRead(salonId, senderId);
  } catch (e) { }
  syncUserReadAndDismiss(senderId, { salonId });

  if (isReadByActiveMembers) {
    await db.markSalonMessageReadByMembers(salonId, messageRecord.id, activeMemberIds);
    io.to(`salon_${salonId}`).emit('salon_messages_read', {
      salonId,
      readerId: activeMemberIds[0],
      readerName: 'Membre actif'
    });
  }

  // Broadcast message to all members currently in the salon room
  io.to(`salon_${salonId}`).emit('new_salon_message', messageRecord);

  const rawSalonName = salonRecord ? salonRecord.name : 'Salon';
  const salonTitle = '#' + rawSalonName.replace(/^#+/, '').trim();

  let pushBody = 'Nouveau message';
  let parsedContent = data.content;
  if (typeof data.content === 'string') {
    const trimmed = data.content.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try { parsedContent = JSON.parse(trimmed); } catch (e) { parsedContent = data.content; }
    }
  }
  if (typeof parsedContent === 'object' && parsedContent !== null) {
    const cap = typeof parsedContent.caption === 'string' ? parsedContent.caption.trim() : '';
    if (parsedContent.text) pushBody = parsedContent.text;
    else if (parsedContent.type === 'sticker') pushBody = parsedContent.name ? `Sticker · ${parsedContent.name}` : 'Sticker';
    else if (parsedContent.type === 'audio') pushBody = cap ? `Audio · ${cap}` : 'Note vocale';
    else if (parsedContent.type === 'image') pushBody = cap ? `Photo · ${cap}` : 'Photo';
    else if (parsedContent.type === 'video') pushBody = cap ? `Vidéo · ${cap}` : 'Vidéo';
    else if (parsedContent.type === 'file') pushBody = cap ? `Fichier · ${cap}` : `Fichier: ${parsedContent.fileName || 'Document'}`;
  } else if (typeof data.content === 'string') {
    pushBody = data.content;
  }

  for (const member of salonMembers) {
    if (member.id !== senderId) {
      let salonAvatar = (salonRecord && salonRecord.avatar_url) ? salonRecord.avatar_url : '/img/logos_notif.png';
      if (salonAvatar.endsWith('.webp')) {
        const candidatePng = salonAvatar.replace(/\.webp$/, '.png');
        const localCandidate = path.join(uploadsDir, path.basename(candidatePng));
        if (fs.existsSync(localCandidate)) {
          salonAvatar = candidatePng;
        }
      }
      const origin = process.env.APP_URL || 'https://chat.digiroys.app';
      const absoluteSalonIcon = new URL(salonAvatar, origin).href + '?v=' + Date.now();

      const isSalonLockedForMember = await db.isChatLockedForUser(member.id, 'salon', String(salonId));
      const finalSalonPushTitle = isSalonLockedForMember ? 'DigiCom' : salonTitle;
      const finalSalonPushBody = isSalonLockedForMember
        ? 'Nouveau message (discussion verrouillée)'
        : `${senderName}: ${pushBody}`;

      pushService.sendNotificationToUser(member.id, {
        title: finalSalonPushTitle,
        body: finalSalonPushBody,
        icon: isSalonLockedForMember ? `${origin}/img/logos_notif.png` : absoluteSalonIcon,
        badge: `${origin}/img/badge-72.webp`,
        tag: `salon-${salonId}`,
        data: {
          url: `/?salon=${salonId}&msg=${messageRecord.id}`,
          channel: 'salon',
          salonId: salonId,
          senderId: senderId,
          senderName: isSalonLockedForMember ? 'DigiCom' : senderName,
          messageId: messageRecord.id,
          isLockedChat: isSalonLockedForMember
        }
      }, { suppressIfActiveInChat: true, salonId: salonId }).catch(err => console.error('[-] Push error for salon message:', err));
    }
  }

  return { success: true, messageRecord };
}

io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('join_support', (data) => {
    if (data && data.senderId) {
      if (!currentUser || currentUser.id === data.senderId || currentUser.role === 'admin' || currentUser.role === 'guest_support') {
        socket.join(`support_${data.senderId}`);
      }
    }
  });

  socket.on('authenticate', (userData) => {
    // 1. Extract token from payload OR cookie header
    let token = userData && userData.token;
    if (!token && socket.request && socket.request.headers && socket.request.headers.cookie) {
      const match = socket.request.headers.cookie.match(/(?:^|;\s*)digicom_token=([^;]+)/);
      if (match) token = match[1];
    }

    if (!token) {
      // Graceful fallback for guest support sessions
      if (userData && (userData.role === 'guest_support' || userData.role === 'trainer') && userData.id) {
        const guestUser = {
          id: String(userData.id),
          username: userData.username || 'Visiteur',
          role: 'guest_support',
          displayName: userData.username || 'Visiteur'
        };
        currentUser = guestUser;
        socket.userId = guestUser.id;
        socket.join(`user_${guestUser.id}`);
        socket.join(`support_${guestUser.id}`);
        return socket.emit('authenticated', { user: guestUser });
      }
      return socket.emit('auth_error', { error: 'Jeton de session manquant.' });
    }

    let decoded;
    let isWidgetToken = false;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      if (SOS_WIDGET_SECRET) {
        try {
          decoded = jwt.verify(token, SOS_WIDGET_SECRET);
          if (decoded && decoded.scope === 'guest_support') {
            isWidgetToken = true;
          }
        } catch (err2) { }
      }
      if (!isWidgetToken && !decoded) {
        return socket.emit('auth_error', { error: 'Session invalide ou expirée.' });
      }
    }

    // Always use verified token identity
    const verifiedUser = isWidgetToken ? {
      id: decoded.sub,
      username: decoded.name || 'Visiteur',
      role: 'guest_support',
      displayName: decoded.name || 'Visiteur'
    } : {
      id: decoded.id,
      username: decoded.username,
      role: decoded.role || 'family',
      displayName: decoded.displayName || decoded.username
    };

    if (!isWidgetToken) {
      const uidStr = String(verifiedUser.id || '');
      if (deletedUserIds.has(uidStr)) {
        socket.emit('force_disconnect', { reason: 'Ce compte a été définitivement supprimé.' });
        return socket.disconnect(true);
      }
      if (bannedUserIds.has(uidStr)) {
        socket.emit('force_disconnect', { reason: 'Votre compte a été suspendu par le SuperAdmin.' });
        return socket.disconnect(true);
      }
      db.getUserById(uidStr).then(dbUser => {
        if (!dbUser) {
          deletedUserIds.add(uidStr);
          disconnectAllUserSockets(uidStr, 'Ce compte a été définitivement supprimé.');
        } else if (Number(dbUser.is_banned) === 1) {
          bannedUserIds.add(uidStr);
          disconnectAllUserSockets(uidStr, 'Votre compte a été suspendu par le SuperAdmin.');
        }
      }).catch(() => { });
    }

    currentUser = verifiedUser;
    socket.userId = verifiedUser.id;

    if (!onlineUsers.has(verifiedUser.id)) {
      onlineUsers.set(verifiedUser.id, new Set());
    }
    onlineUsers.get(verifiedUser.id).add(socket.id);
    db.updateUserLastActive(verifiedUser.id).catch(() => { });

    const rawUid = String(verifiedUser.id);
    const cleanUid = rawUid.replace(/^(user_|admin_)/, '');
    socket.join(`user_${rawUid}`);
    socket.join(`user_${cleanUid}`);
    socket.join(`admin_${cleanUid}`);
    socket.join(rawUid);
    socket.join(`support_${verifiedUser.id}`);
    if (verifiedUser.role === 'admin') {
      socket.join('admin_room');
    }

    // Apply any active chat partner sent right before authentication completed
    if (socket.pendingActiveChatPartner) {
      const pId = socket.pendingActiveChatPartner;
      socket.pendingActiveChatPartner = null;
      socket.activeChatPartner = pId;
      socket.join(`active_chat_${verifiedUser.id}_${pId}`);
      if (String(pId).startsWith('admin_')) {
        socket.join(`active_chat_${pId}`);
      }
    }

    // Auto-join user's Salon rooms
    db.getSalonsForUser(verifiedUser.id).then(salons => {
      if (Array.isArray(salons)) {
        salons.forEach(s => socket.join(`salon_${s.id}`));
      }
    }).catch(err => console.error('[-] Error auto-joining salon rooms:', err));

    socket.emit('presence_initial', {
      onlineUserIds: Array.from(onlineUsers.keys())
    });

    // Replay any active pending incoming call for this user (within 35 seconds) once and consume it
    if (pendingCalls.has(String(verifiedUser.id))) {
      const pending = pendingCalls.get(String(verifiedUser.id));
      pendingCalls.delete(String(verifiedUser.id));
      if (pending && (Date.now() - pending.timestamp < 35000)) {
        socket.emit('call_incoming', pending);
      }
    }
    socket.emit('presence_update', {
      userId: userData.id,
      status: 'online',
      onlineUserIds: Array.from(onlineUsers.keys())
    });
    socket.broadcast.emit('presence_delta', {
      userId: userData.id,
      status: 'online'
    });

    logger.info('SOCKET', `User connected: ${userData.username || userData.id} (role: ${userData.role || 'user'})`, { socketId: socket.id, userId: userData.id });
  });

  // Direct 1-to-1 Private Message (Hermetic & Private between Sender and Receiver)
  socket.on('private_message', async (data) => {
    try {
      if (!currentUser || !currentUser.id) {
        return socket.emit('auth_error', { error: 'Session non authentifiée. Veuillez vous reconnecter.' });
      }

      // Anti-Spam Socket Rate Limiting: Max 12 private messages per 3 seconds per user
      if (isRateLimited(`socket_msg_${currentUser.id}`, 12, 3000)) {
        return socket.emit('message_rejected', {
          id: data && data.id,
          receiverId: data && data.receiverId,
          error: 'Vous envoyez des messages trop rapidement. Veuillez ralentir.'
        });
      }

      const senderId = currentUser.id;
      const senderName = currentUser.displayName || currentUser.username || 'Membre';
      const res = await processAndDeliverPrivateMessage(senderId, senderName, data);
      if (res && res.error) {
        socket.emit('message_rejected', {
          id: data.id,
          receiverId: data.receiverId,
          error: res.error
        });
      }
    } catch (err) {
      console.error('[-] Error handling private_message:', err);
    }
  });

  socket.on('enter_active_chat', (data) => {
    const { partnerId } = data || {};
    const currentUserId = socket.userId || (socket.user ? socket.user.id : null) || (currentUser ? currentUser.id : null);
    if (!currentUserId && partnerId) {
      socket.pendingActiveChatPartner = partnerId;
      return;
    }
    if (currentUserId && partnerId) {
      socket.pendingActiveChatPartner = null;
      if (socket.activeChatPartner && socket.activeChatPartner !== partnerId) {
        socket.leave(`active_chat_${currentUserId}_${socket.activeChatPartner}`);
        socket.leave(`active_chat_${socket.activeChatPartner}`);
      }
      socket.activeChatPartner = partnerId;
      socket.join(`active_chat_${currentUserId}_${partnerId}`);
      if (String(partnerId).startsWith('admin_')) {
        socket.join(`active_chat_${partnerId}`);
      }
      console.log(`[+] Socket ${socket.id} (user ${currentUserId}) entered active chat with ${partnerId}`);
    }
  });

  socket.on('leave_active_chat', (data) => {
    const { partnerId } = data || {};
    socket.pendingActiveChatPartner = null;
    const currentUserId = socket.userId || (socket.user ? socket.user.id : null) || (currentUser ? currentUser.id : null);
    const targetPartner = partnerId || socket.activeChatPartner;
    if (currentUserId) {
      if (targetPartner) {
        socket.leave(`active_chat_${currentUserId}_${targetPartner}`);
        if (targetPartner.startsWith('admin_')) {
          socket.leave(`active_chat_${targetPartner}`);
        }
      }
      if (socket.activeChatPartner) {
        socket.leave(`active_chat_${currentUserId}_${socket.activeChatPartner}`);
        if (socket.activeChatPartner.startsWith('admin_')) {
          socket.leave(`active_chat_${socket.activeChatPartner}`);
        }
      }
      socket.activeChatPartner = null;
      console.log(`[+] Socket ${socket.id} (user ${currentUserId}) left active chat with ${targetPartner}`);
    }
  });

  socket.on('mark_read', async (data) => {
    try {
      const { senderId } = data;
      const currentUserId = socket.userId || (socket.user ? socket.user.id : null) || (currentUser ? currentUser.id : null);
      if (senderId && currentUserId) {
        await db.markMessagesAsRead(currentUserId, senderId);
        io.to(`user_${senderId}`).emit('messages_read_by_recipient', { readerId: currentUserId });
        syncUserReadAndDismiss(currentUserId, { contactId: senderId });
      }
    } catch (err) {
      console.error('[-] Error handling mark_read:', err);
    }
  });

  socket.on('salon_mark_read', async (data) => {
    try {
      const { salonId } = data || {};
      const currentUserId = socket.userId || (socket.user ? socket.user.id : null) || (currentUser ? currentUser.id : null);
      if (salonId && currentUserId) {
        await db.markSalonMessagesAsRead(salonId, currentUserId);
        const currentUserName = (currentUser && (currentUser.displayName || currentUser.username)) || 'Membre';
        io.to(`salon_${salonId}`).emit('salon_messages_read', {
          salonId,
          readerId: currentUserId,
          readerName: currentUserName
        });
        syncUserReadAndDismiss(currentUserId, { salonId });
      }
    } catch (err) {
      console.error('[-] Error handling salon_mark_read:', err);
    }
  });

  // Join & Leave Salon Room Handlers (Restricted to Salon Members or Admins)
  socket.on('join_salon', async (salonId) => {
    try {
      if (!salonId) return;
      if (!currentUser || !currentUser.id) {
        return socket.emit('salon_error', { salonId, message: 'Non authentifié' });
      }
      if (currentUser.role !== 'admin') {
        const members = await db.getSalonMembers(salonId);
        if (!members || !members.some(m => m.id === currentUser.id)) {
          return socket.emit('salon_error', { salonId, message: 'Accès interdit : vous n\'êtes pas membre de ce Salon' });
        }
      }
      socket.join(`salon_${salonId}`);
    } catch (err) {
      console.error('[-] Error handling join_salon:', err);
    }
  });

  socket.on('leave_salon', (salonId) => {
    if (salonId) {
      socket.leave(`salon_${salonId}`);
    }
  });

  // Salon Real-Time Message Handler (Strict Authentication)
  socket.on('salon_message', async (data) => {
    try {
      if (!currentUser || !currentUser.id) {
        return socket.emit('auth_error', { error: 'Session non authentifiée. Veuillez vous reconnecter.' });
      }

      // Anti-Spam Socket Rate Limiting: Max 12 salon messages per 3 seconds per user
      if (isRateLimited(`socket_msg_${currentUser.id}`, 12, 3000)) {
        return socket.emit('salon_error', {
          salonId: data && data.salonId,
          message: 'Vous envoyez des messages trop rapidement dans le salon. Veuillez ralentir.'
        });
      }

      const senderId = currentUser.id;
      const senderName = currentUser.displayName || currentUser.username || 'Membre';
      const res = await processAndDeliverSalonMessage(senderId, senderName, data);
      if (res && res.error) {
        socket.emit('salon_error', {
          salonId: data.salonId,
          message: res.error
        });
      }
    } catch (err) {
      console.error('[-] Error handling salon_message:', err);
    }
  });

  // Support Message (RebOnly SOS Widget)
  socket.on('trainer_message', async (data) => {
    try {
      const msgId = data.id || 'sos_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const senderId = data.senderId || 'guest_' + socket.id;
      const senderName = data.senderName || 'Formateur / Visiteur';
      const context = data.contextData || {};

      const activeRoomName = `active_chat_admin_${senderId}`;
      const activeRoom = io.sockets.adapter.rooms.get(activeRoomName);
      const isRecipientActiveInChat = Boolean(activeRoom && activeRoom.size > 0);

      const messageRecord = {
        id: msgId,
        channelType: 'support',
        senderId: senderId,
        senderName: senderName,
        receiverId: 'admin',
        content: data.content,
        contextData: context,
        is_read: isRecipientActiveInChat ? 1 : 0,
        timestamp: new Date().toISOString()
      };

      await db.saveMessage(messageRecord);

      if (isRecipientActiveInChat) {
        await db.markSupportMessagesAsRead(senderId);
        io.to(`support_${senderId}`).emit('support_read_receipt', { senderId });
        io.to('admin_room').emit('support_read_receipt', { senderId });
      }

      // Join the session room for direct replies
      socket.join(`support_${senderId}`);

      // Emit to Admin room
      io.to('admin_room').emit('support_message', messageRecord);

      // Echo back to sender for acknowledgment
      socket.emit('support_message', messageRecord);

      // Format text snippet for Push & Telegram
      let textSnippet = '';
      if (typeof data.content === 'object' && data.content !== null) {
        textSnippet = data.content.text || (data.content.url ? `[Fichier: ${data.content.fileName || 'pièce jointe'}]` : '[Message]');
      } else if (typeof data.content === 'string') {
        if (data.content.startsWith('{') && data.content.endsWith('}')) {
          try {
            const parsed = JSON.parse(data.content);
            textSnippet = parsed.text || (parsed.url ? `[Fichier: ${parsed.fileName || 'pièce jointe'}]` : data.content);
          } catch (e) {
            textSnippet = data.content;
          }
        } else {
          textSnippet = data.content;
        }
      } else {
        textSnippet = String(data.content || '');
      }

      // Trigger high-priority Web Push to Admin device
      const courseTitle = context.courseTitle || context.pageTitle || '';
      const pushBody = courseTitle ? `[${courseTitle}] : ${textSnippet}` : (textSnippet || 'Demande d\'assistance');

      pushService.sendNotificationToAdmin({
        title: `SOS Support - ${senderName}`,
        body: pushBody,
        icon: '/img/logos_notif.png',
        badge: '/img/badge-72.webp',
        tag: `support-${senderId}`,
        data: {
          url: `/?channel=support&sender=${senderId}&msg=${msgId}`,
          channel: 'support',
          senderId: senderId,
          messageId: msgId
        }
      });

      // Dispatch Real-time Telegram Alert to Admin
      try {
        const { sendTelegramAlert } = require('./telegram-notifier');
        const safeText = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const pageSource = context.courseTitle || context.pageTitle || context.pageUrl || 'Site Web';
        const pageUrl = context.pageUrl || '';

        const textLines = [
          '🆘 <b>[DigiCom SOS] Nouveau message d\'assistance en direct</b>',
          '',
          `👤 <b>Visiteur :</b> ${safeText(senderName)}`,
          `🌐 <b>Provenance :</b> ${safeText(pageSource)}`,
          pageUrl ? `🔗 <b>Page :</b> ${safeText(pageUrl)}` : '',
          `📝 <b>Message :</b>\n${safeText(textSnippet)}`,
          '',
          `⏱️ <i>Reçu à ${new Date().toLocaleTimeString('fr-FR', { timeZone: 'Africa/Porto-Novo' })}</i>`
        ].filter(Boolean).join('\n');

        sendTelegramAlert(textLines).catch(e => console.warn('[-] Telegram SOS support alert error:', e.message));
      } catch (telegramErr) {
        console.warn('[-] Telegram SOS support alert error:', telegramErr.message);
      }

      console.log(`[!] SOS Received from ${senderName} (${senderId})`);
    } catch (err) {
      console.error('[-] Error handling trainer_message:', err);
    }
  });

  // Admin Reply to SOS / Support Ticket (Restricted strictly to SuperAdmin)
  socket.on('admin_reply', async (data) => {
    try {
      if (!currentUser || currentUser.role !== 'admin') {
        return socket.emit('error', { error: 'Accès réservé au SuperAdmin.' });
      }
      const msgId = data.id || 'rep_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      const targetUserId = data.targetUserId;
      const currentAdminId = currentUser.id;

      const activeRoomName = `active_chat_${targetUserId}_${currentAdminId}`;
      const activeRoom = io.sockets.adapter.rooms.get(activeRoomName);
      const isRecipientActiveInChat = Boolean(activeRoom && activeRoom.size > 0);

      const messageRecord = {
        id: msgId,
        channelType: 'support',
        senderId: currentAdminId,
        senderName: currentUser.displayName || 'Support DigiCom',
        receiverId: targetUserId,
        content: data.content,
        contextData: null,
        is_read: isRecipientActiveInChat ? 1 : 0,
        timestamp: new Date().toISOString()
      };

      await db.saveMessage(messageRecord);

      if (isRecipientActiveInChat) {
        await db.markSupportMessagesAsRead(targetUserId);
        io.to(`support_${targetUserId}`).emit('support_read_receipt', { senderId: targetUserId });
        io.to('admin_room').emit('support_read_receipt', { senderId: targetUserId });
      }

      // Deliver to specific support session and admin rooms
      io.to(`support_${targetUserId}`).emit('support_message', messageRecord);
      io.to('admin_room').emit('support_message', messageRecord);
    } catch (err) {
      console.error('[-] Error handling admin_reply:', err);
    }
  });

  socket.on('support_mark_read', async (data) => {
    try {
      const { senderId } = data;
      if (senderId) {
        await db.markSupportMessagesAsRead(senderId);
        io.to(`support_${senderId}`).emit('support_read_receipt', { senderId });
        io.to('admin_room').emit('support_read_receipt', { senderId });
      }
    } catch (err) {
      console.error('[-] Error handling support_mark_read:', err);
    }
  });

  // Typing & Voice Recording indicators (Throttled)
  socket.on('typing', (data) => {
    const senderId = currentUser ? currentUser.id : socket.userId;
    if (senderId && isRateLimited(`socket_typing_${senderId}`, 6, 2000)) {
      return; // Drop excessive typing packets
    }
    if (data && data.receiverId) {
      io.to(`user_${data.receiverId}`).emit('typing', {
        senderId: senderId,
        senderName: currentUser ? (currentUser.displayName || currentUser.username) : 'Membre',
        isTyping: data.isTyping !== false,
        isRecordingVoice: Boolean(data.isRecordingVoice),
        action: data.action || (data.isRecordingVoice ? 'recording_voice' : (data.isTyping === false ? 'stop' : 'typing'))
      });
    } else if (data && data.salonId) {
      socket.to(`salon_${data.salonId}`).emit('salon_typing', {
        salonId: data.salonId,
        userId: senderId,
        userName: currentUser ? (currentUser.displayName || currentUser.username) : 'Un membre',
        isTyping: data.isTyping !== false,
        isRecordingVoice: Boolean(data.isRecordingVoice),
        action: data.action || (data.isRecordingVoice ? 'recording_voice' : (data.isTyping === false ? 'stop' : 'typing'))
      });
    } else if (data && data.channel === 'support') {
      const payload = {
        senderName: data.senderName,
        senderId: data.senderId,
        channel: 'support',
        isTyping: data.isTyping !== false,
        isRecordingVoice: Boolean(data.isRecordingVoice),
        action: data.action || (data.isRecordingVoice ? 'recording_voice' : (data.isTyping === false ? 'stop' : 'typing'))
      };
      if (data.targetRoom) {
        socket.to(data.targetRoom).emit('typing', payload);
      } else {
        socket.to('admin_room').emit('typing', payload);
      }
    }
  });

  socket.on('salon_typing', (data) => {
    const senderId = currentUser ? currentUser.id : socket.userId;
    if (senderId && isRateLimited(`socket_typing_${senderId}`, 6, 2000)) {
      return;
    }
    if (data && data.salonId) {
      socket.to(`salon_${data.salonId}`).emit('salon_typing', {
        salonId: data.salonId,
        userId: senderId,
        userName: currentUser ? (currentUser.displayName || currentUser.username) : 'Un membre',
        isTyping: data.isTyping !== false,
        isRecordingVoice: Boolean(data.isRecordingVoice),
        action: data.action || (data.isRecordingVoice ? 'recording_voice' : (data.isTyping === false ? 'stop' : 'typing'))
      });
    }
  });

  // Delete / Recall Message via Realtime Socket
  socket.on('delete_message', async (data) => {
    try {
      const messageId = data && data.messageId;
      if (!messageId) return;

      const msg = await db.getMessageById(messageId);
      if (!msg) return;

      const userId = currentUser ? currentUser.id : socket.userId;
      const isSender = String(msg.sender_id) === String(userId);
      const isAdmin = (currentUser && currentUser.role === 'admin');
      let isSalonAdminOrCreator = false;

      if (msg.channel_type === 'salon' && msg.receiver_id) {
        const salon = await db.getSalonById(msg.receiver_id);
        if (salon && (String(salon.creator_id) === String(userId) || String(salon.creatorId) === String(userId))) {
          isSalonAdminOrCreator = true;
        } else {
          const members = await db.getSalonMembers(msg.receiver_id);
          const currentMember = members && members.find(m => String(m.id) === String(userId));
          if (currentMember && (currentMember.role === 'admin' || currentMember.role === 'creator')) {
            isSalonAdminOrCreator = true;
          }
        }
      }

      if (!isSender && !isAdmin && !isSalonAdminOrCreator) return;

      if (msg.channel_type === 'salon') {
        await db.softDeleteMessage(messageId, 'all', userId);
        io.to(`salon_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
        return;
      }

      const receiver = msg.receiver_id ? await db.getUserById(msg.receiver_id) : null;
      const isReceiverAdmin = receiver && receiver.role === 'admin';

      if (isAdmin) {
        await db.softDeleteMessage(messageId, 'all', userId);
        io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'all' });
        if (msg.receiver_id) {
          io.to(`user_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
        }
      } else if (isReceiverAdmin) {
        await db.softDeleteMessage(messageId, 'sender_only', userId);
        io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'sender_only' });
        io.to(`user_${msg.receiver_id}`).emit('message_audit_update', {
          messageId,
          status: 'deleted_by_sender',
          deletedBy: currentUser ? (currentUser.displayName || currentUser.username) : 'Membre'
        });
      } else {
        await db.softDeleteMessage(messageId, 'all', userId);
        io.to(`user_${msg.sender_id}`).emit('message_deleted', { messageId, scope: 'all' });
        if (msg.receiver_id) {
          io.to(`user_${msg.receiver_id}`).emit('message_deleted', { messageId, scope: 'all' });
        }
      }
    } catch (e) {
      console.error('[-] Error handling delete_message socket event:', e);
    }
  });

  // Edit Message via Realtime Socket
  socket.on('edit_message', async (data) => {
    try {
      const { messageId, newContent } = data || {};
      if (!messageId || !newContent || typeof newContent !== 'string' || !newContent.trim()) return;

      const userId = currentUser ? currentUser.id : socket.userId;
      if (!userId) return;

      const updatedMsg = await db.editMessage(messageId, userId, newContent.trim());

      const payload = {
        messageId: updatedMsg.id,
        id: updatedMsg.id,
        newContent: updatedMsg.content,
        content: updatedMsg.content,
        sender_id: updatedMsg.sender_id,
        receiver_id: updatedMsg.receiver_id,
        isEdited: 1,
        is_edited: 1,
        editedAt: updatedMsg.edited_at,
        edited_at: updatedMsg.edited_at,
        timestamp: updatedMsg.timestamp
      };

      // Broadcast updated message to sender and receiver or salon room
      if (updatedMsg.channel_type === 'salon') {
        io.to(`salon_${updatedMsg.receiver_id}`).emit('message_edited', payload);
      } else {
        io.to(`user_${updatedMsg.sender_id}`).emit('message_edited', payload);
        if (updatedMsg.receiver_id) {
          io.to(`user_${updatedMsg.receiver_id}`).emit('message_edited', payload);
        }
      }
    } catch (e) {
      console.error('[-] Error handling edit_message socket event:', e);
    }
  });

  // Message Emoji Reaction via Realtime Socket (Anti-Spam Throttled)
  socket.on('message_reaction', async (data) => {
    try {
      const { messageId, emoji } = data || {};
      if (!messageId || !emoji) return;

      const userId = currentUser ? currentUser.id : socket.userId;
      const userName = currentUser ? (currentUser.displayName || currentUser.username) : 'Membre';
      if (!userId) return;

      if (isRateLimited(`socket_react_${userId}`, 15, 5000)) {
        return; // Drop reaction spam packets
      }

      const result = await db.toggleMessageReaction(messageId, userId, userName, emoji);
      const { msg, reactions } = result;

      const payload = {
        messageId,
        id: messageId,
        reactions,
        reactionsJson: result.reactionsJson,
        reactedBy: userId,
        emoji
      };

      // Broadcast reaction update in real time
      if (msg.channel_type === 'salon') {
        io.to(`salon_${msg.receiver_id}`).emit('message_reaction_updated', payload);
      } else {
        io.to(`user_${msg.sender_id}`).emit('message_reaction_updated', payload);
        if (msg.receiver_id) {
          io.to(`user_${msg.receiver_id}`).emit('message_reaction_updated', payload);
        }
      }

      // ---------------- PUSH NOTIFICATION DISPATCH (ONLY WHEN REACTION ADDED, NEVER ON UN-REACT) ----------------
      if (result.action !== 'added') {
        return;
      }

      let snippet = 'un message';
      if (typeof msg.content === 'string') {
        const trimmedContent = msg.content.trim();
        if (trimmedContent.startsWith('{')) {
          try {
            const parsed = JSON.parse(trimmedContent);
            const cType = String(parsed.type || '').toLowerCase();
            if (parsed.text && String(parsed.text).trim()) {
              snippet = String(parsed.text).trim();
            } else if (cType === 'image') {
              snippet = '📷 Photo';
            } else if (cType === 'video') {
              snippet = '🎬 Vidéo';
            } else if (cType === 'voice' || cType === 'audio') {
              snippet = '🎤 Message vocal';
            } else if (cType === 'file' || cType === 'pdf' || cType === 'document') {
              snippet = `📎 ${parsed.fileName || parsed.name || 'Document'}`;
            } else if (cType === 'sticker') {
              snippet = parsed.name ? `Sticker (${parsed.name})` : 'Sticker';
            } else if (cType === 'poll') {
              snippet = `📊 ${parsed.question || 'Sondage'}`;
            } else if (cType === 'meeting' || cType === 'scheduled_meeting') {
              snippet = '📹 Réunion de salon';
            }
          } catch (e) {
            snippet = trimmedContent;
          }
        } else {
          snippet = trimmedContent;
        }
      }
      if (snippet.length > 45) {
        snippet = snippet.substring(0, 42) + '...';
      }

      if (msg.channel_type === 'salon') {
        // In Salon: Notify the author of the message if the reactor is not the author
        const authorId = msg.sender_id;
        if (authorId && String(authorId) !== String(userId) && pushService && typeof pushService.sendNotificationToUser === 'function') {
          const salonObj = await db.getSalonById(msg.receiver_id);
          const salonName = salonObj ? salonObj.name : 'Salon';
          pushService.sendNotificationToUser(authorId, {
            title: `${userName} a réagi ${emoji} dans ${salonName}`,
            body: `Réaction ${emoji} sur : "${snippet}"`,
            url: `/?salon=${encodeURIComponent(msg.receiver_id)}&msg=${encodeURIComponent(messageId)}`,
            icon: '/img/pwa-icon-192.png',
            tag: `reaction-${messageId}`,
            data: {
              salonId: msg.receiver_id,
              messageId: messageId,
              senderId: userId
            }
          }).catch(err => console.error('[-] Push error on salon reaction:', err));
        }
      } else {
        // Private Direct Chat: Notify the recipient
        const targetUserId = (String(msg.sender_id) === String(userId)) ? msg.receiver_id : msg.sender_id;
        if (targetUserId && String(targetUserId) !== String(userId) && pushService && typeof pushService.sendNotificationToUser === 'function') {
          pushService.sendNotificationToUser(targetUserId, {
            title: `${userName} a réagi ${emoji}`,
            body: `Réaction ${emoji} sur : "${snippet}"`,
            url: `/?contact=${encodeURIComponent(userId)}&msg=${encodeURIComponent(messageId)}`,
            icon: '/img/pwa-icon-192.png',
            tag: `reaction-${messageId}`,
            data: {
              contactId: userId,
              senderId: userId,
              messageId: messageId
            }
          }).catch(err => console.error('[-] Push error on direct reaction:', err));
        }
      }
    } catch (e) {
      console.error('[-] Error handling message_reaction socket event:', e);
    }
  });



  // Diagnostic Duo Room WebRTC test handlers
  socket.on('duo_test_join', (data) => {
    if (!data || !data.room) return;
    const room = `diag_duo_${data.room}`;
    socket.join(room);
    const roomMembers = io.sockets.adapter.rooms.get(room);
    if (roomMembers && roomMembers.size > 1) {
      socket.to(room).emit('duo_test_ready');
    }
  });

  socket.on('duo_test_offer', (data) => {
    if (!data || !data.room || !data.offer) return;
    socket.to(`diag_duo_${data.room}`).emit('duo_test_offer', data);
  });

  socket.on('duo_test_answer', (data) => {
    if (!data || !data.room || !data.answer) return;
    socket.to(`diag_duo_${data.room}`).emit('duo_test_answer', data);
  });

  socket.on('duo_test_ice', (data) => {
    if (!data || !data.room || !data.candidate) return;
    socket.to(`diag_duo_${data.room}`).emit('duo_test_ice', data);
  });

  const cleanupSocket = (reason) => {
    const targetUserId = (currentUser && currentUser.id) || socket.userId;

    if (targetUserId && onlineUsers.has(targetUserId)) {
      const userSockets = onlineUsers.get(targetUserId);
      userSockets.delete(socket.id);
      if (userSockets.size === 0) {
        onlineUsers.delete(targetUserId);
        db.updateUserLastActive(targetUserId).then(async () => {
          const userObj = await db.getUserById(targetUserId);
          const nowIso = new Date().toISOString();
          const lastActive = userObj ? (userObj.last_active_at || nowIso) : nowIso;
          const privacy = userObj ? (userObj.privacy_last_seen || 'contacts') : 'contacts';

          io.emit('presence_delta', {
            userId: targetUserId,
            status: 'offline',
            lastActive: lastActive,
            privacyLastSeen: privacy
          });
          io.emit('presence_update', {
            userId: targetUserId,
            status: 'offline',
            onlineUserIds: Array.from(onlineUsers.keys())
          });
        }).catch(() => {
          io.emit('presence_delta', { userId: targetUserId, status: 'offline' });
        });
      }
    } else {
      for (const [uId, socketSet] of onlineUsers.entries()) {
        if (socketSet.has(socket.id)) {
          socketSet.delete(socket.id);
          if (socketSet.size === 0) {
            onlineUsers.delete(uId);
            io.emit('presence_delta', { userId: uId, status: 'offline' });
          }
        }
      }
    }

    if (socket.activeCallTarget) {
      const rawTarget = String(socket.activeCallTarget);
      const cleanTarget = rawTarget.replace(/^(user_|admin_)/, '');
      io.to(`user_${rawTarget}`).to(`user_${cleanTarget}`).to(`admin_${cleanTarget}`).to(rawTarget).emit('call_ended', {
        endedBy: currentUser ? currentUser.id : socket.userId,
        reason: 'Correspondant déconnecté'
      });
      socket.activeCallTarget = null;
    }

    if (socket.activeChatPartner && targetUserId) {
      socket.leave(`active_chat_${targetUserId}_${socket.activeChatPartner}`);
      socket.activeChatPartner = null;
    }

    console.log(`[-] Socket cleaned up (${reason}): ${socket.id}`);
  };

  socket.on('disconnect', (reason) => cleanupSocket(`disconnect: ${reason}`));
  socket.on('error', (err) => cleanupSocket(`error: ${err ? err.message : 'unknown'}`));
});

// Automatic Asset Minification (AST-based, 100% loss-free)
const buildMinifiedAssets = require('./build-minify');
try {
  buildMinifiedAssets();
} catch (e) {
  console.warn('[-] Error during asset minification on startup:', e);
}

// Daily Automated Task Reminder Checker
async function checkDailyTaskReminders() {
  try {
    const todayDateStr = new Date().toISOString().split('T')[0];
    const tasksDue = await db.getTasksDueForReminder(todayDateStr);

    for (const task of tasksDue) {
      const assignedName = task.assigned_name || task.assigned_username || 'Toute l\'équipe';
      const annMsgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);

      const annRecord = {
        id: annMsgId,
        channelType: 'salon',
        senderId: 'system',
        senderName: 'Système Salon',
        receiverId: task.salon_id,
        content: JSON.stringify({
          type: 'task_reminder',
          isTaskAnnouncement: true,
          action: 'reminder',
          taskId: task.id,
          title: task.title,
          assignedName: assignedName,
          assignedTo: task.assigned_to,
          dueDate: task.due_date,
          text: `⏰ Rappel : La tâche "${task.title}" (Assignée à : ${assignedName}) est prévue pour aujourd'hui !`
        }),
        contextData: null,
        is_read: 0,
        timestamp: new Date().toISOString()
      };

      await db.saveMessage(annRecord);
      io.to(`salon_${task.salon_id}`).emit('new_salon_message', annRecord);

      // Targeted Web Push Notification specifically to assigned user
      if (task.assigned_to) {
        pushService.sendNotificationToUser(task.assigned_to, {
          title: `⏰ Rappel de Tâche (Aujourd'hui)`,
          body: `La tâche "${task.title}" est prévue pour aujourd'hui ! Cliquez pour mettre à jour son statut.`,
          icon: '/img/logos_notif.png',
          data: { url: `/?salon=${task.salon_id}`, channel: 'salon', salonId: task.salon_id }
        }).catch(e => console.error('[-] Push error for task reminder:', e));
      }

      await db.updateTaskReminderDate(task.id, todayDateStr);
    }
  } catch (err) {
    console.error('[-] Error checking daily task reminders:', err);
  }
}

// Mutual Push Reminders for Direct 1-on-1 Deadlines (Anti-Oubli)
async function checkDirectDeadlinesReminders() {
  try {
    const todayDateStr = new Date().toISOString().split('T')[0];
    const deadlinesDue = await db.getDirectDeadlinesDueForReminder();

    for (const item of deadlinesDue) {
      const u1 = await db.getUserById(item.user1_id);
      const u2 = await db.getUserById(item.user2_id);
      const u1Name = u1 ? (u1.display_name || u1.username) : 'Votre contact';
      const u2Name = u2 ? (u2.display_name || u2.username) : 'Votre contact';

      // Push to user1
      pushService.sendNotificationToUser(item.user1_id, {
        title: `Échéance Partagée avec ${u2Name}`,
        body: `Rappel : "${item.title}" est prévue pour aujourd'hui !`,
        icon: '/img/logos_notif.png',
        data: { url: `/?contact=${item.user2_id}&openDeadlines=true`, channel: 'private', contactId: item.user2_id, openDeadlines: true }
      }).catch(e => console.error('[-] Push deadline error u1:', e));

      // Push to user2
      pushService.sendNotificationToUser(item.user2_id, {
        title: `Échéance Partagée avec ${u1Name}`,
        body: `Rappel : "${item.title}" est prévue pour aujourd'hui !`,
        icon: '/img/logos_notif.png',
        data: { url: `/?contact=${item.user1_id}&openDeadlines=true`, channel: 'private', contactId: item.user1_id, openDeadlines: true }
      }).catch(e => console.error('[-] Push deadline error u2:', e));

      await db.updateDirectDeadlineReminderDate(item.id, todayDateStr);
    }
  } catch (err) {
    console.error('[-] Error checking direct deadline reminders:', err);
  }
}

// Run task reminder & direct deadline check on startup and every 30 minutes
setTimeout(checkDailyTaskReminders, 10000);
setInterval(checkDailyTaskReminders, 30 * 60 * 1000);
setTimeout(checkDirectDeadlinesReminders, 15000);
setInterval(checkDirectDeadlinesReminders, 15 * 60 * 1000);

async function checkScheduledMeetingReminders() {
  try {
    const reminders = await db.checkUpcomingScheduledMeetings();
    if (reminders && reminders.length > 0) {
      for (const r of reminders) {
        const salon = await db.getSalonById(r.salonId);
        const salonName = salon ? salon.name : 'Salon';
        const meetingTitle = r.meetingData.title || 'Réunion';
        const members = await db.getSalonMembers(r.salonId);

        const isNow = (r.type === 'now');
        const notifTitle = isNow
          ? `🔔 C'est l'heure : ${salonName}`
          : `⏰ Rappel Réunion : ${salonName}`;
        const notifBody = isNow
          ? `La réunion "${meetingTitle}" commence maintenant ! Cliquez pour rejoindre.`
          : `La réunion "${meetingTitle}" démarre dans 15 minutes !`;

        // Diffuser l'alerte socket en direct dans le salon
        io.to(`salon_${r.salonId}`).emit('salon_meeting_reminder', {
          salonId: r.salonId,
          salonName,
          meetingData: r.meetingData,
          isNow
        });

        // Notifications Push à tous les membres du salon
        for (const m of members) {
          io.to(`user_${m.id}`).emit('salon_meeting_reminder', {
            salonId: r.salonId,
            salonName,
            meetingData: r.meetingData,
            isNow
          });

          pushService.sendNotificationToUser(m.id, {
            title: notifTitle,
            body: notifBody,
            icon: '/img/icon-192.png',
            badge: '/img/icon-192.png',
            data: {
              type: 'meeting_reminder',
              salonId: r.salonId,
              salonName: salonName,
              roomName: r.meetingData.roomName,
              scheduledAt: r.meetingData.scheduledAt,
              url: `/?openSalonMeeting=true&salonId=${r.salonId}&roomName=${encodeURIComponent(r.meetingData.roomName || '')}`
            }
          }).catch(err => console.error('[-] Push error for meeting reminder:', err));
        }
      }
    }
  } catch (err) {
    console.error('[-] Error checking scheduled meeting reminders:', err.message);
  }
}

// Vérification continue des rappels de réunion toutes les 20 secondes (Worker 0 uniquement)
if (!process.env.IS_STICKY_WORKER || process.env.WORKER_INDEX === '0') {
  setTimeout(checkScheduledMeetingReminders, 4000);
  setInterval(checkScheduledMeetingReminders, 20 * 1000);
}

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (process.env.IS_STICKY_WORKER === 'true') {
  const { setupWorker } = require('./sticky-cluster');
  setupWorker(io);
  console.log(`[+] DigiCom Worker PID ${process.pid} (Worker #${process.env.WORKER_INDEX}) active & linked to sticky balancer.`);
} else {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`====================================================`);
    console.log(` 🚀 DigiCom Server is running on port ${PORT}`);
    console.log(` 🔒 E2EE & VAPID Sovereign Realtime Engine Ready`);
    console.log(`====================================================`);
  });
}
