/**
 * DigiCom - Nightly Web Push Subscription Hygiene Cron
 *
 * Performs automated maintenance on the push_subscriptions table:
 * 1. Purges orphan subscriptions belonging to deleted users
 * 2. Deduplicates stale subscriptions per user (keeps most recent active endpoint)
 * 3. Validates endpoint URLs and encryption keys (p256dh / auth)
 * 4. Invalidates RAM caches and sends a summary report to Telegram
 */

const db = require('./database');
const pushService = require('./push-service');
const logger = require('./logger');
const { sendTelegramAlert } = require('./telegram-notifier');

async function runPushHygiene() {
  const startTime = Date.now();
  const nowIso = new Date().toISOString();

  console.log('\n======================================================');
  console.log(`[PUSH_HYGIENE] Démarrage du job d'hygiène : ${nowIso}`);
  console.log('======================================================');

  try {
    // Étape 1/4 : Analyse des souscriptions orphelines
    console.log('[*] Étape 1/4 : Analyse des souscriptions orphelines...');
    const orphanRes = await db.run(`
      DELETE FROM push_subscriptions
      WHERE user_id IS NULL
         OR TRIM(user_id) = ''
         OR user_id NOT IN (SELECT id FROM users)
    `);
    const orphansDeleted = (orphanRes && orphanRes.changes) || 0;
    console.log(`[+] Souscriptions orphelines supprimées : ${orphansDeleted}`);

    // Étape 2/4 : Dédoublonnage des endpoints identiques (tout en conservant tous les appareils actifs de l'utilisateur)
    console.log('[*] Étape 2/4 : Dédoublonnage des endpoints en double...');
    const dupRes = await db.run(`
      DELETE FROM push_subscriptions
      WHERE id NOT IN (
        SELECT MAX(id)
        FROM push_subscriptions
        GROUP BY user_id, endpoint
      )
    `);
    const duplicatesPruned = (dupRes && dupRes.changes) || 0;
    console.log(`[+] Anciennes souscriptions en doublon nettoyées : ${duplicatesPruned}`);

    // Étape 3/4 : Vérification de l'intégrité des endpoints
    console.log('[*] Étape 3/4 : Vérification de l\'intégrité des endpoints...');
    const invalidRes = await db.run(`
      DELETE FROM push_subscriptions
      WHERE endpoint IS NULL
         OR (endpoint NOT LIKE 'https://%' AND endpoint NOT LIKE 'fcm:%')
         OR p256dh IS NULL
         OR TRIM(p256dh) = ''
         OR auth IS NULL
         OR TRIM(auth) = ''
    `);
    const invalidDeleted = (invalidRes && invalidRes.changes) || 0;
    console.log(`[+] Endpoints corrompus supprimés : ${invalidDeleted}`);

    // Étape 4/4 : Invalidation des caches RAM et comptage final
    if (pushService && typeof pushService.invalidateAllPushCache === 'function') {
      pushService.invalidateAllPushCache();
      console.log('[+] Caches mémoire RAM invalidés et rafraîchis.');
    }

    const remainingRow = await db.get(`SELECT COUNT(*) as total FROM push_subscriptions`);
    const remainingCount = (remainingRow && remainingRow.total) || 0;
    const durationMs = Date.now() - startTime;

    console.log('======================================================');
    console.log(`[✓] Job d'hygiène terminé avec succès en ${durationMs}ms !`);
    console.log(`    - Total abonnements sains restants : ${remainingCount}`);
    console.log(`    - Orphelins purgés : ${orphansDeleted}`);
    console.log(`    - Doublons archivés : ${duplicatesPruned}`);
    console.log(`    - Invalides nettoyés : ${invalidDeleted}`);
    console.log('======================================================\n');

    logger.info(
      'PUSH_HYGIENE',
      `Nettoyage nocturne achevé (${remainingCount} abonnés actifs)`,
      { orphansDeleted, duplicatesPruned, invalidDeleted, durationMs }
    );

    const telegramHtml = [
      `🧹 <b>DigiCom — Hygiène Nocturne Web Push</b>`,
      ``,
      `✅ <b>Statut :</b> Terminé avec succès (${durationMs} ms)`,
      `📱 <b>Abonnements sains actifs :</b> <code>${remainingCount}</code>`,
      `🗑️ <b>Doublons nettoyés :</b> <code>${duplicatesPruned}</code>`,
      `👻 <b>Orphelins purgés :</b> <code>${orphansDeleted}</code>`,
      `⚠️ <b>Endpoints invalides :</b> <code>${invalidDeleted}</code>`
    ].join('\n');

    await sendTelegramAlert(telegramHtml);
    console.log('[+] Rapport Telegram transmis avec succès.');
    if (require.main === module) {
      process.exit(0);
    }
    return { success: true, remainingCount, orphansDeleted, duplicatesPruned, invalidDeleted, durationMs };
  } catch (err) {
    console.error('[-] Erreur critique lors du job d\'hygiène Push :', err);
    logger.error('PUSH_HYGIENE', `Échec du nettoyage nocturne: ${err.message}`);
    if (require.main === module) {
      process.exit(1);
    }
    throw err;
  }
}

if (require.main === module) {
  runPushHygiene();
}

module.exports = { runPushHygiene };


