/**
 * DigiCom Telegram Real-Time Monitoring & Alert Daemon
 * Performs 60s automated health checks on:
 *   1. HTTP API & App Responsiveness (http://localhost:3000/api/status)
 *   2. Docker Container Health ('digicom' container status)
 *   3. VPS System Memory & RAM Usage
 *   4. VPS Disk Storage Capacity
 *
 * Sends formatted instant Telegram notifications on incidents and resolution.
 */

const http = require('http');
const https = require('https');
const dns = require('dns');
const { exec } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}

// Load environment variables from server/.env if present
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

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const CHECK_INTERVAL_MS = parseInt(process.env.MONITOR_INTERVAL_MS || '60000', 10);
const APP_STATUS_URL = process.env.MONITOR_APP_URL || 'https://chat.digiroys.app/api/status';

const state = {
  appDown: false,
  dockerDown: false,
  diskHigh: false,
  ramLow: false,
  lastAlertTime: 0
};

/**
 * Send a message via Telegram Bot API
 */
function sendTelegramMessage(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn('[!] Telegram Bot Token or Chat ID not configured. Skipping alert dispatch.');
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const payload = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: text,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    });

    const req = https.request(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      family: 4,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: 10000
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          console.log('[+] Telegram notification dispatched successfully.');
          resolve(true);
        } else {
          console.error(`[-] Telegram API error (${res.statusCode}):`, body);
          resolve(false);
        }
      });
    });

    req.on('error', (err) => {
      console.error('[-] Failed to contact Telegram API:', err.message);
      resolve(false);
    });

    req.on('timeout', () => {
      req.destroy();
      console.error('[-] Telegram API request timed out.');
      resolve(false);
    });

    req.write(payload);
    req.end();
  });
}

/**
 * Check HTTP Application Status
 */
function checkAppHttp() {
  return new Promise((resolve) => {
    const start = Date.now();
    const req = http.get(APP_STATUS_URL, { timeout: 8000 }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        const duration = Date.now() - start;
        if (res.statusCode === 200) {
          try {
            const data = JSON.parse(body);
            if (data.status === 'ok' || data.success) {
              return resolve({ ok: true, duration });
            }
          } catch (e) { }
        }
        resolve({ ok: false, statusCode: res.statusCode, duration });
      });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'TIMEOUT (>8s)' });
    });
  });
}

/**
 * Check Docker Container Status
 */
function checkDockerContainer() {
  return new Promise((resolve) => {
    exec("docker inspect -f '{{.State.Status}}' digicom", (err, stdout) => {
      if (err) {
        return resolve({ ok: false, status: 'NOT_FOUND' });
      }
      const status = (stdout || '').trim();
      if (status === 'running') {
        resolve({ ok: true, status });
      } else {
        resolve({ ok: false, status });
      }
    });
  });
}

/**
 * Check Disk Space Usage
 */
function checkDiskUsage() {
  return new Promise((resolve) => {
    exec("df -k / | tail -n 1", (err, stdout) => {
      if (err) return resolve({ ok: true, percent: 0 });
      const parts = stdout.trim().split(/\s+/);
      if (parts.length >= 5) {
        const percentStr = parts[4].replace('%', '');
        const percent = parseInt(percentStr, 10) || 0;
        resolve({ ok: percent < 92, percent });
      } else {
        resolve({ ok: true, percent: 0 });
      }
    });
  });
}

/**
 * Main Health Check Loop
 */
async function runHealthCheck() {
  const timestamp = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo' });

  const [httpResult, dockerResult, diskResult] = await Promise.all([
    checkAppHttp(),
    checkDockerContainer(),
    checkDiskUsage()
  ]);

  const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const ramOk = freeMemMb > 35; // Warning if free RAM < 35MB

  let hasNewIncident = false;
  let hasResolution = false;

  // 1. App HTTP Status State
  if (!httpResult.ok && !state.appDown) {
    state.appDown = true;
    hasNewIncident = true;
  } else if (httpResult.ok && state.appDown) {
    state.appDown = false;
    hasResolution = true;
  }

  // 2. Docker Status State
  if (!dockerResult.ok && !state.dockerDown) {
    state.dockerDown = true;
    hasNewIncident = true;
  } else if (dockerResult.ok && state.dockerDown) {
    state.dockerDown = false;
    hasResolution = true;
  }

  // 3. Disk Space State
  if (!diskResult.ok && !state.diskHigh) {
    state.diskHigh = true;
    hasNewIncident = true;
  } else if (diskResult.ok && state.diskHigh) {
    state.diskHigh = false;
    hasResolution = true;
  }

  // 4. RAM Low State
  if (!ramOk && !state.ramLow) {
    state.ramLow = true;
    hasNewIncident = true;
  } else if (ramOk && state.ramLow) {
    state.ramLow = false;
    hasResolution = true;
  }

  // Dispatch Incidents Alert
  if (hasNewIncident) {
    let msg = `🚨 <b>ALERTE INCIDENT - DIGICOM VPS</b> 🚨\n`;
    msg += `───────────────────────────────\n`;
    if (state.appDown) {
      msg += `❌ <b>Application HTTP</b> : HORS-LIGNE (${httpResult.error || 'Statut ' + httpResult.statusCode})\n`;
    }
    if (state.dockerDown) {
      msg += `❌ <b>Conteneur Docker</b> : ARRÊTÉ (${dockerResult.status})\n`;
    }
    if (state.diskHigh) {
      msg += `⚠️ <b>Espace Disque VPS</b> : CRITIQUE (${diskResult.percent}% utilisé)\n`;
    }
    if (state.ramLow) {
      msg += `⚠️ <b>Mémoire RAM VPS</b> : FAIBLE (${freeMemMb} MB / ${totalMemMb} MB libres)\n`;
    }
    msg += `───────────────────────────────\n`;
    msg += `🌐 <b>Domaine</b> : https://chat.digiroys.app\n`;
    msg += `⏱️ <b>Horodatage</b> : ${timestamp}\n`;
    msg += `🛠️ <b>Action</b> : Vérifiez <code>docker logs digicom</code> sur le VPS.`;

    await sendTelegramMessage(msg);
  }

  // Dispatch Resolution Alert
  if (hasResolution && !state.appDown && !state.dockerDown && !state.diskHigh && !state.ramLow) {
    let msg = `✅ <b>INCIDENT RÉSOLU - DIGICOM VPS</b>\n`;
    msg += `───────────────────────────────\n`;
    msg += `🟢 <b>Application</b> : Opérationnelle (HTTP 200 OK - ${httpResult.duration}ms)\n`;
    msg += `🟢 <b>Conteneur Docker</b> : Actif (${dockerResult.status})\n`;
    msg += `💾 <b>Disque VPS</b> : ${diskResult.percent}% (Normal)\n`;
    msg += `🧠 <b>Mémoire RAM</b> : ${freeMemMb} MB libres\n`;
    msg += `⏱️ <b>Horodatage</b> : ${timestamp}`;

    await sendTelegramMessage(msg);
  }
}

// Check for test CLI flag
if (process.argv.includes('--test')) {
  console.log('[*] Running Telegram Monitor Test Dispatch...');
  const testMsg = `🔔 <b>TEST MONITORING TELEGRAM - DIGICOM</b> 🔔\n\nVotre Bot de surveillance VPS est configuré avec succès et prêt à vous alerter en cas de défaillance.\n\n⏱️ <i>${new Date().toLocaleString('fr-FR')}</i>`;
  sendTelegramMessage(testMsg).then((success) => {
    if (success) {
      console.log('[+] Test notification sent successfully to Telegram!');
    } else {
      console.error('[-] Test failed. Please check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in server/.env');
    }
    process.exit(0);
  });
} else {
  console.log(`====================================================`);
  console.log(` 🤖 DigiCom Telegram Monitoring Daemon Active`);
  console.log(` ⏱️ Health Check Interval: ${CHECK_INTERVAL_MS / 1000}s`);
  console.log(`====================================================`);

  // Run initial check and set interval loop
  runHealthCheck();
  setInterval(runHealthCheck, CHECK_INTERVAL_MS);
}
