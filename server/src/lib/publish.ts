import { query } from '../db/pool.js';
import { presignDownload } from './s3.js';
import { decryptSecret } from './crypto.js';
import { recordTokenFailure, recordTokenSuccess } from './tokenHealth.js';
import { publishFacebookMedia, publishInstagram, type PublishMedia } from './meta.js';
import { composeParamsFromRecipe, composeVideo, extractFrameJpeg } from './composeVideo.js';
import type { EditRecipe, Platform } from '../../../shared/types.js';

export interface PlatformResult {
  platform: Platform;
  ok: boolean;
  id?: string;
  error?: string;
}
export type PublishOutcome =
  | { error: string }
  | { ok: boolean; results: PlatformResult[] };

/**
 * Publie réellement un post sur ses plateformes cibles via la Graph API.
 * Utilisé par l'endpoint manuel ET le scheduler (auto-publication).
 * Marque le post `published` si toutes les cibles réussissent.
 */
export async function publishPost(id: string): Promise<PublishOutcome> {
  const { rows: prows } = await query('SELECT caption, targets, status, account_id FROM posts WHERE id = $1', [id]);
  const post = prows[0];
  if (!post) return { error: 'Post introuvable' };
  // Garde-fou anti-doublon : on ne republie jamais un post déjà publié.
  if (post.status === 'published') return { error: 'Ce post est déjà publié.' };
  const targets = (post.targets as Platform[]) ?? [];

  // Compte lié au post → on en déduit la « connexion » (page_id partagé entre la
  // ligne Instagram et la ligne Facebook). Permet de publier sur le bon compte
  // même quand plusieurs comptes existent (comptes de test).
  let boundPageId: string | null = null;
  if (post.account_id) {
    const { rows } = await query('SELECT page_id FROM social_accounts WHERE id = $1', [post.account_id]);
    boundPageId = (rows[0]?.page_id as string) ?? null;
  }
  if (!targets.length) return { error: 'Aucune plateforme cible.' };

  const { rows: media } = await query(
    'SELECT s3_key, media_type, edit_recipe FROM post_media WHERE post_id = $1 ORDER BY order_index',
    [id],
  );
  if (!media.length) return { error: 'Aucun visuel à publier.' };
  // Médias présignés (URL publique temporaire) + type. Une vidéo éditée est composée à la volée
  // (fond + recadrage/filtres + overlays + calque PNG + découpe + audio) via ffmpeg avant publication.
  const mediaItems: PublishMedia[] = await Promise.all(
    media.map(async (m) => {
      let key = m.s3_key as string;
      let thumbOffsetMs: number | undefined;
      let coverJpeg: Buffer | undefined;
      const recipe = m.edit_recipe as EditRecipe | null;
      if (m.media_type === 'video' && recipe) {
        key = await composeVideo(composeParamsFromRecipe(key, recipe));
        // Couverture : une image au milieu de la vidéo (plus représentative que la 1ʳᵉ).
        // Instagram (Reel) accepte un offset (thumb_offset) ; Facebook exige l'image (thumb).
        const durMs = Math.round(
          (recipe.bakeDurationSec ?? (recipe.trim ? recipe.trim.end - recipe.trim.start : 1)) * 1000,
        );
        thumbOffsetMs = Math.min(Math.max(durMs - 100, 0), Math.round(durMs / 2));
        // L'image de couverture n'est utile qu'à Facebook (Instagram se contente de l'offset).
        if (targets.includes('facebook')) {
          coverJpeg = await extractFrameJpeg(key, thumbOffsetMs / 1000).catch(() => undefined);
        }
      }
      return {
        url: await presignDownload(key, 3600),
        type: m.media_type === 'video' ? ('video' as const) : ('image' as const),
        thumbOffsetMs,
        coverJpeg,
      };
    }),
  );
  const caption = (post.caption as string) ?? '';

  const results: PlatformResult[] = [];
  for (const platform of targets) {
    // En priorité : la ligne de la connexion liée (même page_id) pour cette plateforme.
    // Sinon (post sans compte explicite) : dernier compte connecté de la plateforme.
    const { rows } = boundPageId
      ? await query(
          `SELECT id, external_id, access_token FROM social_accounts
           WHERE platform = $1 AND page_id = $2 AND kind = 'connected' AND access_token IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
          [platform, boundPageId],
        )
      : await query(
          `SELECT id, external_id, access_token FROM social_accounts
           WHERE platform = $1 AND kind = 'connected' AND access_token IS NOT NULL
           ORDER BY created_at DESC LIMIT 1`,
          [platform],
        );
    const acc = rows[0];
    if (!acc) {
      results.push({ platform, ok: false, error: 'Aucun compte connecté pour cette plateforme.' });
      continue;
    }
    try {
      const token = decryptSecret(acc.access_token as string);
      const extId = acc.external_id as string;
      const mid = platform === 'instagram'
        ? await publishInstagram(extId, token, mediaItems, caption)
        : await publishFacebookMedia(extId, token, mediaItems, caption);
      results.push({ platform, ok: true, id: mid });
      await recordTokenSuccess(acc.id as string);
    } catch (err) {
      await recordTokenFailure(acc.id as string, err);
      results.push({ platform, ok: false, error: (err as Error).message });
    }
  }

  const ok = results.every((r) => r.ok);
  if (ok) {
    const firstId = results.find((r) => r.id)?.id ?? null;
    await query(
      "UPDATE posts SET status = 'published', published_at = now(), external_media_id = $2 WHERE id = $1",
      [id, firstId],
    );
  }
  return { ok, results };
}
