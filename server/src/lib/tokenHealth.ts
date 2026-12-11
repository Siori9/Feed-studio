import { query } from '../db/pool.js';
import { isTokenError } from './meta.js';
import { sendPush } from './push.js';

/**
 * Suivi de la santé des connexions Meta (colonne social_accounts.token_error).
 * Alimenté par la synchro périodique du feed et par les publications : le client
 * s'en sert pour afficher une alerte « reconnecte ton compte ».
 */

/**
 * Si `err` est une erreur de jeton (expiré, révoqué, app supprimée…), la mémorise sur le
 * compte. Envoie une notification la première fois seulement (passage OK → en erreur),
 * pour ne pas spammer toutes les 30 min. Les autres erreurs sont ignorées.
 */
export async function recordTokenFailure(accountId: string, err: unknown): Promise<void> {
  if (!isTokenError(err)) return;
  const message = err.message.replace(/^Graph API: /, '');
  const { rows } = await query(
    `UPDATE social_accounts SET token_error = $2, token_error_at = now()
     WHERE id = $1 AND token_error IS NULL
     RETURNING platform, username`,
    [accountId, message],
  );
  if (!rows[0]) {
    // Déjà en erreur : on garde la date de première détection, on rafraîchit juste le message.
    await query('UPDATE social_accounts SET token_error = $2 WHERE id = $1', [accountId, message]);
    return;
  }
  const name = (rows[0].username as string | null) ?? 'un compte';
  const platform = rows[0].platform === 'instagram' ? 'Instagram' : 'Facebook';
  await sendPush({
    title: `⚠️ Connexion ${platform} expirée`,
    body: `${name} : reconnecte le compte dans Réglages, sinon les publications échoueront.`,
    url: '/settings',
  }).catch(() => undefined);
}

/** Un appel a réussi avec le jeton du compte : la connexion est saine. */
export async function recordTokenSuccess(accountId: string): Promise<void> {
  await query(
    'UPDATE social_accounts SET token_error = NULL, token_error_at = NULL WHERE id = $1 AND token_error IS NOT NULL',
    [accountId],
  );
}
