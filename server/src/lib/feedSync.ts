import { query } from '../db/pool.js';
import { decryptSecret } from './crypto.js';
import { deleteObject, mirrorRemoteToCellar } from './s3.js';
import { fetchFacebookPosts, fetchInstagramMedia, fetchInstagramProfile, fetchTokenExpiry, type RawMedia } from './meta.js';
import { recordTokenFailure, recordTokenSuccess } from './tokenHealth.js';

interface AccountRow {
  id: string;
  platform: 'instagram' | 'facebook';
  external_id: string;
  username: string | null;
  access_token: string | null;
}

/**
 * Met une image distante (CDN) en miroir dans Cellar, une seule fois : si une clé existe déjà
 * pour ce média (contenu figé), on la réutilise sans re-télécharger. Renvoie la clé (ou null).
 */
async function mirrorOnce(existingKey: string | null, srcUrl: string | null | undefined): Promise<string | null> {
  if (existingKey) return existingKey;
  if (!srcUrl) return null;
  return mirrorRemoteToCellar(srcUrl);
}

/**
 * Rafraîchit le profil Instagram (nom, compteurs, bio) et met sa photo de profil en miroir
 * dans Cellar : l'URL CDN de l'avatar expire (403). Best-effort — ne casse jamais la synchro.
 * La photo PEUT changer : on re-télécharge une URL CDN fraîche et on remplace l'ancienne clé.
 */
async function refreshProfilePic(account: AccountRow, token: string): Promise<void> {
  try {
    const profile = await fetchInstagramProfile(account.external_id, token);
    let newKey: string | null = null;
    if (profile.profilePicUrl) newKey = await mirrorRemoteToCellar(profile.profilePicUrl);
    // Si le miroir échoue, on garde l'avatar Cellar existant (on ne le perd pas).
    if (!newKey) {
      await query(
        `UPDATE social_accounts SET full_name = $1, followers_count = $2, media_count = $3,
                biography = $4, profile_pic_url = COALESCE($5, profile_pic_url) WHERE id = $6`,
        [profile.name, profile.followersCount, profile.mediaCount, profile.biography,
         profile.profilePicUrl, account.id],
      );
      return;
    }
    const { rows } = await query('SELECT profile_pic_s3_key FROM social_accounts WHERE id = $1', [account.id]);
    const oldKey = rows[0]?.profile_pic_s3_key as string | null;
    await query(
      `UPDATE social_accounts SET full_name = $1, followers_count = $2, media_count = $3,
              biography = $4, profile_pic_url = $5, profile_pic_s3_key = $6 WHERE id = $7`,
      [profile.name, profile.followersCount, profile.mediaCount, profile.biography,
       profile.profilePicUrl, newKey, account.id],
    );
    if (oldKey && oldKey !== newKey) await deleteObject(oldKey);
  } catch (err) {
    console.error(`[feedSync] avatar ${account.id} :`, (err as Error).message);
  }
}

async function upsertMedia(accountId: string, m: RawMedia): Promise<void> {
  const { rows } = await query(
    'SELECT media_s3_key, thumb_s3_key FROM published_cache WHERE account_id = $1 AND external_id = $2',
    [accountId, m.id],
  );
  const existing = rows[0] ?? {};
  // On fige l'image fixe : la photo pour un média image, la miniature pour une vidéo.
  // (On ne met pas la vidéo elle-même en miroir : seule la vignette pose problème ici.)
  const mediaSrc = m.media_type === 'VIDEO' ? null : m.media_url;
  const mediaKey = await mirrorOnce(existing.media_s3_key ?? null, mediaSrc);
  const thumbKey = await mirrorOnce(existing.thumb_s3_key ?? null, m.thumbnail_url);
  await query(
    `INSERT INTO published_cache (account_id, external_id, media_type, media_url, thumbnail_url, permalink, caption, posted_at, fetched_at, media_s3_key, thumb_s3_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9, $10)
     ON CONFLICT (account_id, external_id)
     DO UPDATE SET caption = EXCLUDED.caption, media_url = EXCLUDED.media_url,
                   thumbnail_url = EXCLUDED.thumbnail_url, fetched_at = now(),
                   media_s3_key = EXCLUDED.media_s3_key, thumb_s3_key = EXCLUDED.thumb_s3_key`,
    [accountId, m.id, m.media_type, m.media_url ?? m.thumbnail_url ?? '', m.thumbnail_url ?? null,
     m.permalink ?? null, m.caption ?? null, m.timestamp, mediaKey, thumbKey],
  );
}

/** Supprime du cache les médias qui ne sont plus renvoyés par la plateforme (supprimés à la source). */
async function pruneCache(accountId: string, keepIds: string[]): Promise<void> {
  // Garde-fou : une liste vide (réponse Graph API vide/transitoire) ferait matcher TOUTES
  // les lignes (`x <> ALL(ARRAY[]::text[])` = TRUE) et viderait tout le cache + les objets
  // Cellar. On préfère garder un cache éventuellement périmé plutôt qu'une suppression massive.
  if (!keepIds.length) return;
  // On récupère d'abord les clés Cellar des lignes à supprimer pour les effacer aussi (best-effort).
  const { rows } = await query(
    'SELECT media_s3_key, thumb_s3_key FROM published_cache WHERE account_id = $1 AND external_id <> ALL($2::text[])',
    [accountId, keepIds],
  );
  await query(
    'DELETE FROM published_cache WHERE account_id = $1 AND external_id <> ALL($2::text[])',
    [accountId, keepIds],
  );
  for (const r of rows) {
    if (r.media_s3_key) await deleteObject(r.media_s3_key as string);
    if (r.thumb_s3_key) await deleteObject(r.thumb_s3_key as string);
  }
}

/**
 * Rafraîchit le cache d'UN compte connecté. Renvoie le nb de médias.
 * Met aussi à jour la santé de la connexion : erreur de jeton mémorisée en cas d'échec,
 * effacée et date d'expiration réelle relue en cas de succès.
 */
export async function syncAccount(account: AccountRow): Promise<number> {
  if (!account.access_token) return 0;
  const token = decryptSecret(account.access_token);
  let count: number;
  try {
    count = await syncWithToken(account, token);
  } catch (err) {
    await recordTokenFailure(account.id, err);
    throw err;
  }
  await recordTokenSuccess(account.id);
  const expiry = await fetchTokenExpiry(token);
  if (expiry !== undefined) {
    await query('UPDATE social_accounts SET token_expires_at = $2 WHERE id = $1', [account.id, expiry]);
  }
  return count;
}

async function syncWithToken(account: AccountRow, token: string): Promise<number> {
  if (account.platform === 'instagram') {
    await refreshProfilePic(account, token);
    const media = await fetchInstagramMedia(account.external_id, token);
    for (const m of media) await upsertMedia(account.id, m);
    await pruneCache(account.id, media.map((m) => m.id));
    return media.length;
  }

  const posts = await fetchFacebookPosts(account.external_id, token);
  for (const p of posts) {
    const { rows } = await query(
      'SELECT media_s3_key FROM published_cache WHERE account_id = $1 AND external_id = $2',
      [account.id, p.id],
    );
    const mediaKey = await mirrorOnce(rows[0]?.media_s3_key ?? null, p.full_picture);
    await query(
      `INSERT INTO published_cache (account_id, external_id, media_type, media_url, thumbnail_url, permalink, caption, posted_at, fetched_at, media_s3_key)
       VALUES ($1, $2, 'POST', $3, $4, $5, $6, $7, now(), $8)
       ON CONFLICT (account_id, external_id)
       DO UPDATE SET caption = EXCLUDED.caption, media_url = EXCLUDED.media_url, fetched_at = now(),
                     media_s3_key = EXCLUDED.media_s3_key`,
      [account.id, p.id, p.full_picture ?? '', p.full_picture ?? null, p.permalink_url ?? null,
       p.message ?? null, p.created_time, mediaKey],
    );
  }
  await pruneCache(account.id, posts.map((p) => p.id));
  return posts.length;
}

/** Rafraîchit un compte par son id. */
export async function syncAccountById(accountId: string): Promise<number> {
  const { rows } = await query('SELECT * FROM social_accounts WHERE id = $1', [accountId]);
  if (!rows[0]) return 0;
  return syncAccount(rows[0] as unknown as AccountRow);
}

/**
 * Rafraîchit un compte ET son/ses compte(s) lié(s) (même page_id : Instagram ↔ Page Facebook).
 * Le compte principal peut lever une erreur (remontée à l'appelant) ; les liés sont best-effort.
 */
export async function syncAccountAndLinkedById(accountId: string): Promise<void> {
  const { rows } = await query('SELECT * FROM social_accounts WHERE id = $1', [accountId]);
  const acc = rows[0];
  if (!acc) return;
  await syncAccount(acc as unknown as AccountRow);
  const pageId = acc.page_id as string | null;
  if (!pageId) return;
  const { rows: linked } = await query(
    "SELECT * FROM social_accounts WHERE page_id = $1 AND id <> $2 AND kind = 'connected'",
    [pageId, accountId],
  );
  for (const row of linked) {
    try {
      await syncAccount(row as unknown as AccountRow);
    } catch (err) {
      console.error(`[feedSync] compte lié ${row.id} :`, (err as Error).message);
    }
  }
}

/** Rafraîchit tous les comptes (utilisé par le scheduler). */
export async function syncAllAccounts(): Promise<void> {
  const { rows } = await query('SELECT * FROM social_accounts');
  for (const row of rows) {
    try {
      await syncAccount(row as unknown as AccountRow);
    } catch (err) {
      console.error(`[feedSync] compte ${row.id} :`, (err as Error).message);
    }
  }
}
