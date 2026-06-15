import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { syncAccountAndLinkedById } from '../lib/feedSync.js';
import { mapPublished } from '../lib/mappers.js';
import { presignDownload } from '../lib/s3.js';
import type { Platform } from '../../../shared/types.js';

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

      const { rows } = await query(
        'SELECT * FROM published_cache WHERE account_id = $1 ORDER BY posted_at DESC',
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
}
