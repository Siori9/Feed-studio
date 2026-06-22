import { pool, query } from '../db/pool.js';
import { decryptSecret } from '../lib/crypto.js';
import { fetchInstagramProfile } from '../lib/meta.js';
import { deleteObject, mirrorRemoteToCellar } from '../lib/s3.js';

// Rafraîchit les infos publiques (photo, nom, compteurs) des comptes Instagram connectés
// à partir de leur token stocké. Usage : npm run sync-profile --prefix server

async function main(): Promise<void> {
  const { rows } = await query(
    "SELECT id, external_id, access_token, profile_pic_s3_key FROM social_accounts WHERE platform = 'instagram' AND access_token IS NOT NULL",
  );
  for (const r of rows) {
    try {
      const token = decryptSecret(r.access_token as string);
      const p = await fetchInstagramProfile(r.external_id as string, token);
      // Miroir Cellar de l'avatar (l'URL CDN expire) ; on garde la clé existante si le miroir échoue.
      const newKey = p.profilePicUrl ? await mirrorRemoteToCellar(p.profilePicUrl) : null;
      const oldKey = r.profile_pic_s3_key as string | null;
      await query(
        `UPDATE social_accounts
         SET full_name = $1, profile_pic_url = $2, followers_count = $3, media_count = $4, biography = $5,
             profile_pic_s3_key = COALESCE($6, profile_pic_s3_key)
         WHERE id = $7`,
        [p.name, p.profilePicUrl, p.followersCount, p.mediaCount, p.biography, newKey, r.id],
      );
      if (newKey && oldKey && oldKey !== newKey) await deleteObject(oldKey);
      console.log(`@${p.username} — photo ${p.profilePicUrl ? '✅' : '—'}, ${p.followersCount ?? '?'} abonnés, ${p.mediaCount ?? '?'} posts`);
    } catch (err) {
      console.error(`Compte ${r.external_id} : ${(err as Error).message}`);
    }
  }
}

main()
  .then(() => pool.end())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
