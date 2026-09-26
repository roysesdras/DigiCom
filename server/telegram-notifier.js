/**
 * DigiCom Telegram Notification Service
 * Sends structured, formatted alerts to the administrator's Telegram.
 */

const https = require('https');
const dns = require('dns');
const path = require('path');
const fs = require('fs');

if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}

// Fallback to load .env if not loaded by parent process
if (!process.env.TELEGRAM_BOT_TOKEN) {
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

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';

/**
 * Send an alert via Telegram Bot API
 * @param {string} htmlMessage Formatted HTML string
 * @returns {Promise<boolean>}
 */
function sendTelegramAlert(htmlMessage) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn('[!] Telegram Bot Token or Chat ID not configured. Skipping alert dispatch.');
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const payload = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: htmlMessage,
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
      timeout: 12000
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          console.log('[+] Telegram alert dispatched successfully.');
          resolve(true);
        } else {
          console.error(`[-] Telegram API returned status ${res.statusCode}:`, body);
          resolve(false);
        }
      });
    });

    req.on('error', (err) => {
      console.error('[-] Failed to dispatch Telegram alert:', err.message);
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

module.exports = { sendTelegramAlert };
