import webpush from 'web-push';
import { query } from '../db/pool.js';
import { env, pushConfigured } from './env.js';

let configured = false;
function ensureConfigured(): boolean {
  if (configured) return true;
  if (!pushConfigured()) return false;
  webpush.setVapidDetails(env.vapid.subject, env.vapid.publicKey, env.vapid.privateKey);
  configured = true;
  return true;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  postId?: string;
}

/** Envoie une notification à tous les abonnés (ou à un user précis). Purge les abonnements morts. */
export async function sendPush(payload: PushPayload, userId?: string): Promise<void> {
  if (!ensureConfigured()) return;
  const { rows } = userId
    ? await query('SELECT * FROM push_subscriptions WHERE user_id = $1', [userId])
    : await query('SELECT * FROM push_subscriptions');

  const body = JSON.stringify(payload);
  await Promise.all(
    rows.map(async (s) => {
      const sub = { endpoint: s.endpoint as string, keys: { p256dh: s.p256dh as string, auth: s.auth as string } };
      try {
        await webpush.sendNotification(sub, body);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]);
        }
      }
    }),
  );
}
