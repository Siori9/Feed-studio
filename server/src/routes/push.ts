import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { env, pushConfigured } from '../lib/env.js';
import type { PushSubscriptionPayload } from '../../../shared/types.js';

export async function pushRoutes(app: FastifyInstance): Promise<void> {
  // GET /push/key — clé publique VAPID pour s'abonner côté client
  app.get('/push/key', async (_req, reply) => {
    if (!pushConfigured()) return reply.code(503).send({ error: 'Push non configuré' });
    return { publicKey: env.vapid.publicKey };
  });

  // POST /push/subscribe — enregistre l'abonnement du navigateur
  app.post<{ Body: PushSubscriptionPayload }>('/push/subscribe', async (req, reply) => {
    const sub = req.body;
    if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
      return reply.code(400).send({ error: 'Abonnement invalide' });
    }
    await query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id,
         p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [req.user!.sub, sub.endpoint, sub.keys.p256dh, sub.keys.auth],
    );
    return reply.code(201).send({ ok: true });
  });

  // POST /push/unsubscribe
  app.post<{ Body: { endpoint?: string } }>('/push/unsubscribe', async (req, reply) => {
    if (req.body?.endpoint) {
      await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [req.body.endpoint]);
    }
    return { ok: true };
  });

  // POST /push/test — envoie une notif de test à l'utilisateur courant
  app.post('/push/test', async (req) => {
    const { sendPush } = await import('../lib/push.js');
    await sendPush({ title: 'feed-studio', body: 'Notification de test ✅', url: '/' }, req.user!.sub);
    return { ok: true };
  });
}
