import jwt from 'jsonwebtoken';
import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { env, metaConfigured } from '../lib/env.js';
import { encryptSecret } from '../lib/crypto.js';
import {
  buildAuthUrl,
  fetchGrantedPermissions,
  fetchPagesOverview,
  REQUIRED_SCOPES,
  resolveConnection,
  resolveFromUserToken,
  type MetaConnection,
} from '../lib/meta.js';
import { mapAccount } from '../lib/mappers.js';
import { deleteObject, mirrorRemoteToCellar, presignDownload } from '../lib/s3.js';
import type { TokenDiagnosis } from '../../../shared/types.js';

/** Enregistre (ou met à jour) le compte Instagram Pro + sa Page Facebook à partir d'une connexion résolue. */
async function storeConnection(conn: MetaConnection, userId: string): Promise<void> {
  const encToken = encryptSecret(conn.pageAccessToken);
  // Miroir Cellar de l'avatar (l'URL CDN expire) — best-effort, null si échec/non configuré.
  const picKey = conn.igProfilePicUrl ? await mirrorRemoteToCellar(conn.igProfilePicUrl) : null;
  await query(
    `INSERT INTO social_accounts (platform, external_id, page_id, username, access_token, token_expires_at, connected_by, kind,
                                  full_name, profile_pic_url, followers_count, media_count, biography, profile_pic_s3_key)
     VALUES ('instagram', $1, $2, $3, $4, $5, $6, 'connected', $7, $8, $9, $10, $11, $12)
     ON CONFLICT (platform, external_id)
     DO UPDATE SET access_token = EXCLUDED.access_token, token_expires_at = EXCLUDED.token_expires_at,
                   username = EXCLUDED.username, page_id = EXCLUDED.page_id, kind = 'connected',
                   full_name = EXCLUDED.full_name, profile_pic_url = EXCLUDED.profile_pic_url,
                   followers_count = EXCLUDED.followers_count, media_count = EXCLUDED.media_count,
                   biography = EXCLUDED.biography, token_error = NULL, token_error_at = NULL,
                   profile_pic_s3_key = COALESCE(EXCLUDED.profile_pic_s3_key, social_accounts.profile_pic_s3_key)`,
    [
      conn.igUserId, conn.pageId, conn.igUsername, encToken, conn.expiresAt, userId,
      conn.igName, conn.igProfilePicUrl, conn.igFollowersCount, conn.igMediaCount, conn.igBiography, picKey,
    ],
  );
  await query(
    `INSERT INTO social_accounts (platform, external_id, page_id, username, access_token, token_expires_at, connected_by, kind)
     VALUES ('facebook', $1, $1, $2, $3, $4, $5, 'connected')
     ON CONFLICT (platform, external_id)
     DO UPDATE SET access_token = EXCLUDED.access_token, token_expires_at = EXCLUDED.token_expires_at,
                   username = EXCLUDED.username, kind = 'connected', token_error = NULL, token_error_at = NULL`,
    [conn.pageId, conn.pageName, encToken, conn.expiresAt, userId],
  );
}

export async function accountRoutes(app: FastifyInstance): Promise<void> {
  // GET /accounts — comptes (connectés + découverts), sans les tokens
  app.get('/accounts', async () => {
    const { rows } = await query('SELECT * FROM social_accounts ORDER BY created_at');
    // Avatar : on sert l'URL Cellar présignée (stable) quand la photo a été mise en miroir ;
    // sinon on retombe sur l'URL CDN d'origine (peut être expirée).
    return Promise.all(
      rows.map(async (r) => {
        const acc = mapAccount(r);
        if (r.profile_pic_s3_key) acc.profilePicUrl = await presignDownload(r.profile_pic_s3_key as string);
        return acc;
      }),
    );
  });

  // POST /accounts/token — connecter son compte Pro via un jeton collé manuellement
  app.post<{ Body: { token?: string } }>('/accounts/token', async (req, reply) => {
    const token = req.body?.token?.trim();
    if (!token) return reply.code(400).send({ error: 'Jeton requis' });
    try {
      const conn = await resolveFromUserToken(token);
      await storeConnection(conn, req.user!.sub);
      return { ok: true, username: conn.igUsername, page: conn.pageName };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // POST /accounts/diagnose — analyse un jeton collé et explique ce qui manque
  app.post<{ Body: { token?: string } }>('/accounts/diagnose', async (req, reply) => {
    const token = req.body?.token?.trim();
    if (!token) return reply.code(400).send({ error: 'Jeton requis' });

    const advice: string[] = [];
    let grantedScopes: string[] = [];
    let declinedScopes: string[] = [];

    try {
      const perms = await fetchGrantedPermissions(token);
      grantedScopes = perms.granted;
      declinedScopes = perms.declined;
    } catch (err) {
      return reply.send({
        ok: false,
        grantedScopes: [],
        missingScopes: REQUIRED_SCOPES,
        declinedScopes: [],
        pages: [],
        verdict: "Jeton invalide ou expiré : impossible de lire ses permissions.",
        advice: ['Régénère un jeton utilisateur dans le Graph API Explorer.'],
      } satisfies TokenDiagnosis);
    }

    const missingScopes = REQUIRED_SCOPES.filter((s) => !grantedScopes.includes(s));

    let pages: { name: string; hasInstagram: boolean }[] = [];
    let pagesError = false;
    if (!missingScopes.includes('pages_show_list') && !missingScopes.includes('pages_read_engagement')) {
      try {
        pages = await fetchPagesOverview(token);
      } catch {
        pagesError = true;
      }
    }

    // Verdict
    let ok = false;
    let verdict: string;
    if (missingScopes.length) {
      verdict = `Permission(s) manquante(s) : ${missingScopes.join(', ')}.`;
      advice.push(
        "Dans le Graph API Explorer, coche ces permissions PUIS clique « Generate Access Token ».",
      );
      if (missingScopes.includes('pages_read_engagement')) {
        advice.push(
          "Dans la fenêtre de consentement Facebook, sélectionne bien TA PAGE (ne pas passer cette étape).",
        );
      }
    } else if (pagesError) {
      verdict = "Permissions OK, mais l'accès aux Pages a échoué.";
      advice.push("Re-sélectionne ta Page dans le consentement, et vérifie que tu es admin de la Page.");
    } else if (!pages.length) {
      verdict = "Aucune Page Facebook accordée à ce jeton.";
      advice.push("Régénère le jeton et coche ta Page dans la fenêtre de consentement.");
    } else if (!pages.some((p) => p.hasInstagram)) {
      verdict = `Page(s) trouvée(s) (${pages.map((p) => p.name).join(', ')}), mais aucun compte Instagram Business lié.`;
      advice.push("Passe ton compte Instagram en Pro et relie-le à la Page (Instagram → Réglages → Compte lié).");
    } else {
      ok = true;
      const ig = pages.find((p) => p.hasInstagram)!;
      verdict = `Jeton valide ✅ — Page « ${ig.name} » avec compte Instagram lié. Tu peux le connecter.`;
    }

    return { ok, grantedScopes, missingScopes, declinedScopes, pages, verdict, advice } satisfies TokenDiagnosis;
  });

  // GET /accounts/oauth/start — renvoie l'URL d'autorisation Facebook (state signé = user id)
  app.get('/accounts/oauth/start', async (req, reply) => {
    if (!metaConfigured()) return reply.code(503).send({ error: 'Meta non configuré sur le serveur' });
    const state = jwt.sign({ sub: req.user!.sub }, env.jwtSecret, { expiresIn: '10m' });
    return { url: buildAuthUrl(state) };
  });

  // GET /accounts/oauth/callback — Facebook redirige ici (route publique)
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    '/accounts/oauth/callback',
    async (req, reply) => {
      const { code, state, error } = req.query;
      const redirectBase = `${env.clientOrigin}/settings`;
      if (error || !code || !state) {
        return reply.redirect(`${redirectBase}?meta=error`);
      }
      let userId: string;
      try {
        userId = (jwt.verify(state, env.jwtSecret) as { sub: string }).sub;
      } catch {
        return reply.redirect(`${redirectBase}?meta=badstate`);
      }
      try {
        const conn = await resolveConnection(code);
        await storeConnection(conn, userId);
        return reply.redirect(`${redirectBase}?meta=ok`);
      } catch (err) {
        req.log.error(err);
        return reply.redirect(`${redirectBase}?meta=error`);
      }
    },
  );

  // DELETE /accounts/:id — déconnecter un compte
  app.delete<{ Params: { id: string } }>('/accounts/:id', async (req, reply) => {
    // Clés Cellar à nettoyer AVANT suppression (published_cache est effacé par la cascade FK) :
    // photo de profil en miroir + médias/vignettes du cache du feed. Best-effort.
    const { rows: acc } = await query('SELECT profile_pic_s3_key FROM social_accounts WHERE id = $1', [req.params.id]);
    const { rows: cache } = await query(
      'SELECT media_s3_key, thumb_s3_key FROM published_cache WHERE account_id = $1',
      [req.params.id],
    );
    await query('DELETE FROM social_accounts WHERE id = $1', [req.params.id]);
    const keys = new Set<string>();
    if (acc[0]?.profile_pic_s3_key) keys.add(acc[0].profile_pic_s3_key as string);
    for (const r of cache) {
      if (r.media_s3_key) keys.add(r.media_s3_key as string);
      if (r.thumb_s3_key) keys.add(r.thumb_s3_key as string);
    }
    for (const key of keys) await deleteObject(key);
    return reply.code(204).send();
  });
}
