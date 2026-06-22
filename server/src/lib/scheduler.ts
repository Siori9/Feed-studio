import cron from 'node-cron';
import { query } from '../db/pool.js';
import { sendPush } from './push.js';
import { syncAllAccounts } from './feedSync.js';
import { publishPost } from './publish.js';

/**
 * Tâches planifiées :
 *  - chaque minute : posts à l'heure (scheduled_at <= now) -> auto-publication si activée,
 *    sinon simple rappel par notification.
 *  - toutes les 30 min : rafraîchit le cache du feed réel (si Meta configuré).
 */
// Verrou en mémoire : empêche deux cycles de publication de se chevaucher
// (une publication peut dépasser 1 min ; sans ce verrou le tick suivant
// re-traiterait les mêmes posts → doublons + ordre cassé).
let publishing = false;

export function startScheduler(): void {
  cron.schedule('* * * * *', async () => {
    if (publishing) {
      console.log('[scheduler] cycle précédent encore en cours, tick ignoré.');
      return;
    }
    publishing = true;
    try {
      // ORDER BY position DESC : on publie du bas-droite (position haute) vers le haut-gauche
      // (position basse). Comme Instagram affiche le plus récent en haut-gauche, le dernier
      // publié (position la plus basse) finit en tête → le feed correspond à l'ordre de la grille.
      const { rows } = await query(
        `SELECT id, caption, auto_publish FROM posts
         WHERE status = 'scheduled' AND scheduled_at <= now() AND reminder_sent_at IS NULL
         ORDER BY scheduled_at ASC, position DESC`,
      );
      for (const post of rows) {
        const preview = (post.caption as string).slice(0, 80) || 'Publication prête';
        const postId = post.id as string;

        // Claim atomique : on réserve le post AVANT de le publier. Si 0 ligne
        // revient, un autre processus l'a déjà pris → on saute (anti-doublon).
        const claim = await query(
          "UPDATE posts SET reminder_sent_at = now() WHERE id = $1 AND reminder_sent_at IS NULL RETURNING id",
          [postId],
        );
        if (claim.rowCount === 0) {
          console.log(`[scheduler] post ${postId} déjà réservé ailleurs, ignoré.`);
          continue;
        }

        if (post.auto_publish) {
          try {
            const outcome = await publishPost(postId);
            if ('error' in outcome || !outcome.ok) {
              const reason = 'error' in outcome
                ? outcome.error
                : outcome.results.filter((r) => !r.ok).map((r) => `${r.platform} : ${r.error}`).join(' — ');
              await sendPush({ title: '⚠️ Auto-publication échouée', body: reason.slice(0, 120), url: `/post/${postId}`, postId });
              console.error(`[scheduler] auto-publication échouée (${postId}) : ${reason}`);
            } else {
              console.log(`[scheduler] post ${postId} auto-publié ✅`);
            }
          } catch (err) {
            console.error(`[scheduler] auto-publication erreur (${postId}) :`, err);
          }
        } else {
          await sendPush({ title: '⏰ À publier maintenant', body: preview, url: `/post/${postId}`, postId });
          console.log(`[scheduler] rappel envoyé pour le post ${postId}`);
        }
        // Note : le post est déjà marqué traité par le claim atomique ci-dessus.
      }
    } catch (err) {
      console.error('[scheduler] erreur planification :', err);
    } finally {
      publishing = false;
    }
  });

  // Rafraîchissement périodique du feed réel (tous comptes connectés + découverts)
  cron.schedule('*/30 * * * *', async () => {
    try {
      await syncAllAccounts();
    } catch (err) {
      console.error('[scheduler] sync feeds :', err);
    }
  });

  console.log('[scheduler] démarré.');
}
