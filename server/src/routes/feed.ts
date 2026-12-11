import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { syncAccountAndLinkedById } from '../lib/feedSync.js';
import { mapPublished } from '../lib/mappers.js';
import { presignDownload } from '../lib/s3.js';
import { MAX_PINNED_POSTS, type Platform } from '../../../shared/types.js';

/** Médias en cache pour un compte précis (ou le 1er compte de la plateforme si non précisé). */
async function resolveAccountId(platform: Platform, accountId?: string): Promise<string | null> {
  if (accountId) return accountId;
  const { rows } = await query(
    `SELECT id FROM social_accounts WHERE platform = $1 ORDER BY kind = 'connected' DESC, created_at LIMIT 1`,
    [platform],
  );
  return rows[0]?.id ?? null;
}

export async function feedRoutes(app: FastifyInstance): Promise<void> {
  // GET /feed/:platform?accountId=&refresh=1 — feed réel d'un compte (cache, rafraîchi à la demande)
  app.get<{ Params: { platform: Platform }; Querystring: { refresh?: string; accountId?: string } }>(
    '/feed/:platform',
    async (req, reply) => {
      const { platform } = req.params;
      if (platform !== 'instagram' && platform !== 'facebook') {
        return reply.code(400).send({ error: 'Plateforme inconnue' });
      }
      const accountId = await resolveAccountId(platform, req.query.accountId);
      if (!accountId) return [];

      if (req.query.refresh) {
        try {
          await syncAccountAndLinkedById(accountId);
        } catch (err) {
          req.log.error(err);
          return reply.code(502).send({ error: `Échec de la synchronisation : ${(err as Error).message}` });
        }
      }

      // Épinglés d'abord (dernier épinglé en tête, comme Instagram), puis du plus récent au plus ancien.
      const { rows } = await query(
        'SELECT * FROM published_cache WHERE account_id = $1 ORDER BY pinned_at DESC NULLS LAST, posted_at DESC',
        [accountId],
      );
      // On sert l'URL Cellar présignée (stable) quand le média a été mis en miroir ;
      // sinon on retombe sur l'URL CDN d'origine (peut être expirée).
      return Promise.all(
        rows.map(async (r) => {
          const item = mapPublished(r, platform);
          if (r.media_s3_key) item.mediaUrl = await presignDownload(r.media_s3_key as string);
          if (r.thumb_s3_key) {
            item.thumbnailUrl = await presignDownload(r.thumb_s3_key as string);
          } else if (r.media_s3_key && item.thumbnailUrl) {
            // Pas de miniature mise en miroir mais une image Cellar existe : on évite de servir
            // une miniature CDN expirée (Facebook surtout) en retombant sur l'image Cellar stable.
            item.thumbnailUrl = item.mediaUrl;
          }
          return item;
        }),
      );
    },
  );

  // PUT /feed/items/:id/pin — épingle / désépingle une publication dans l'aperçu du feed.
  // Instagram limite à 3 épinglés par profil : au-delà, on refuse (il faut d'abord en retirer un).
  app.put<{ Params: { id: string }; Body: { pinned?: boolean } }>('/feed/items/:id/pin', async (req, reply) => {
    const pinned = req.body?.pinned === true;
    const { rows } = await query('SELECT account_id, pinned_at FROM published_cache WHERE id = $1', [req.params.id]);
    const item = rows[0];
    if (!item) return reply.code(404).send({ error: 'Publication introuvable' });

    if (pinned && !item.pinned_at) {
      const { rows: c } = await query(
        'SELECT count(*)::int AS n FROM published_cache WHERE account_id = $1 AND pinned_at IS NOT NULL',
        [item.account_id],
      );
      if ((c[0].n as number) >= MAX_PINNED_POSTS) {
        return reply.code(409).send({
          error: `Instagram n'autorise que ${MAX_PINNED_POSTS} publications épinglées : désépingles-en une d'abord.`,
        });
      }
      await query('UPDATE published_cache SET pinned_at = now() WHERE id = $1', [req.params.id]);
    } else if (!pinned) {
      await query('UPDATE published_cache SET pinned_at = NULL WHERE id = $1', [req.params.id]);
    }
    return reply.code(204).send();
  });
}
