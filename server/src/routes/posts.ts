import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { query, withTransaction } from '../db/pool.js';
import { deleteObject, presignDownload } from '../lib/s3.js';
import { publishPost } from '../lib/publish.js';
import { mapMedia, mapPost } from '../lib/mappers.js';
import type { EditRecipe, MediaType, Platform, Post, PostMedia, PostStatus } from '../../../shared/types.js';

interface MediaInput {
  s3Key: string;
  mediaType?: MediaType;
  orderIndex?: number;
  width?: number | null;
  height?: number | null;
  originalS3Key?: string | null;
  editRecipe?: EditRecipe | null;
}

/** Ajoute les URLs présignées (image, original, overlays de la recette). */
async function withPresignedUrls(m: PostMedia): Promise<PostMedia> {
  const url = await presignDownload(m.s3Key);
  const originalUrl = m.originalS3Key ? await presignDownload(m.originalS3Key) : undefined;
  let editRecipe = m.editRecipe ?? null;
  if (editRecipe) {
    const next = { ...editRecipe };
    if (next.overlays?.length) {
      next.overlays = await Promise.all(
        next.overlays.map(async (o) => ({ ...o, url: await presignDownload(o.s3Key) })),
      );
    }
    if (next.frame?.s3Key) {
      next.frame = { ...next.frame, url: await presignDownload(next.frame.s3Key) };
    }
    editRecipe = next;
  }
  return { ...m, url, originalUrl, editRecipe };
}

interface PostInput {
  caption?: string;
  targets?: Platform[];
  accountId?: string | null;
  scheduledAt?: string | null;
  status?: PostStatus;
  autoPublish?: boolean;
  media?: MediaInput[];
}

/** Création d'un groupe « puzzle » : un visuel découpé en rows×cols tranches. */
interface GroupInput {
  caption?: string;
  targets?: Platform[];
  accountId?: string | null;
  scheduledAt?: string | null;
  autoPublish?: boolean;
  rows: number;
  cols: number;
  /** Une tranche par cellule, en ordre row-major (0 = haut-gauche). */
  slices: MediaInput[];
}

/** Charge un post avec ses médias et des URLs présignées. */
async function loadPost(id: string): Promise<Post | null> {
  const { rows } = await query('SELECT * FROM posts WHERE id = $1', [id]);
  if (!rows[0]) return null;
  const { rows: mediaRows } = await query(
    'SELECT * FROM post_media WHERE post_id = $1 ORDER BY order_index',
    [id],
  );
  const media = await Promise.all(mediaRows.map((m) => withPresignedUrls(mapMedia(m))));
  return mapPost(rows[0], media);
}

/** Rassemble toutes les clés Cellar référencées par des lignes post_media (image, original,
 *  et celles nichées dans edit_recipe : overlays, cadre, PNG cuit). Dédupliqué. */
function collectMediaKeys(rows: Array<{ s3_key?: string | null; original_s3_key?: string | null; edit_recipe?: unknown }>): string[] {
  const keys = new Set<string>();
  for (const r of rows) {
    if (r.s3_key) keys.add(r.s3_key);
    if (r.original_s3_key) keys.add(r.original_s3_key);
    const recipe = r.edit_recipe as EditRecipe | null | undefined;
    if (recipe?.overlays) for (const o of recipe.overlays) if (o?.s3Key) keys.add(o.s3Key);
    if (recipe?.frame?.s3Key) keys.add(recipe.frame.s3Key);
    if (recipe?.bakePngKey) keys.add(recipe.bakePngKey);
  }
  return [...keys];
}

async function replaceMedia(client: import('pg').PoolClient, postId: string, media: MediaInput[]): Promise<void> {
  await client.query('DELETE FROM post_media WHERE post_id = $1', [postId]);
  for (let i = 0; i < media.length; i++) {
    const m = media[i];
    await client.query(
      `INSERT INTO post_media (post_id, s3_key, media_type, order_index, width, height, original_s3_key, edit_recipe)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        postId, m.s3Key, m.mediaType ?? 'image', m.orderIndex ?? i, m.width ?? null, m.height ?? null,
        m.originalS3Key ?? null, m.editRecipe ? JSON.stringify(m.editRecipe) : null,
      ],
    );
  }
}

export async function postRoutes(app: FastifyInstance): Promise<void> {
  // GET /posts — tous les drafts/planifiés, triés pour la grille
  app.get<{ Querystring: { status?: PostStatus } }>('/posts', async (req) => {
    const { status } = req.query;
    const { rows } = status
      ? await query('SELECT id FROM posts WHERE status = $1 ORDER BY position, scheduled_at NULLS LAST, created_at', [status])
      : await query('SELECT id FROM posts ORDER BY position, scheduled_at NULLS LAST, created_at');
    return Promise.all(rows.map((r) => loadPost(r.id as string)));
  });

  // GET /posts/:id
  app.get<{ Params: { id: string } }>('/posts/:id', async (req, reply) => {
    const post = await loadPost(req.params.id);
    if (!post) return reply.code(404).send({ error: 'Post introuvable' });
    return post;
  });

  // POST /posts — créer un draft
  app.post<{ Body: PostInput }>('/posts', async (req, reply) => {
    const body = req.body ?? {};
    const status: PostStatus = body.scheduledAt ? 'scheduled' : (body.status ?? 'draft');
    const id = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO posts (status, caption, scheduled_at, targets, account_id, auto_publish, created_by, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE((SELECT MIN(position) - 1 FROM posts), 0))
         RETURNING id`,
        [status, body.caption ?? '', body.scheduledAt ?? null, body.targets ?? [], body.accountId ?? null, body.autoPublish ?? false, req.user!.sub],
      );
      const newId = rows[0].id as string;
      if (body.media?.length) await replaceMedia(client, newId, body.media);
      return newId;
    });
    return reply.code(201).send(await loadPost(id));
  });

  // POST /posts/group — créer un groupe « puzzle » (N posts liés, 1 visuel découpé)
  app.post<{ Body: GroupInput }>('/posts/group', async (req, reply) => {
    const body = req.body ?? ({} as GroupInput);
    const rows = Math.trunc(body.rows);
    const cols = Math.trunc(body.cols);
    const slices = body.slices ?? [];
    if (!(rows >= 1 && cols >= 1) || rows * cols < 2) {
      return reply.code(400).send({ error: 'Cadre invalide (au moins 2 cellules).' });
    }
    if (slices.length !== rows * cols) {
      return reply.code(400).send({ error: `Attendu ${rows * cols} tranches, reçu ${slices.length}.` });
    }
    const status: PostStatus = body.scheduledAt ? 'scheduled' : 'draft';
    const ids = await withTransaction(async (client) => {
      // Bloc contigu placé en haut de la grille, dans l'ordre row-major.
      const { rows: minRows } = await client.query('SELECT COALESCE(MIN(position), 0) AS m FROM posts');
      const base = (minRows[0].m as number) - slices.length;
      const groupId = randomUUID();
      const created: string[] = [];
      for (let idx = 0; idx < slices.length; idx++) {
        // La légende ne va que sur la 1ʳᵉ tranche (le post « principal » du puzzle).
        const caption = idx === 0 ? (body.caption ?? '') : '';
        const { rows: r } = await client.query(
          `INSERT INTO posts (status, caption, scheduled_at, targets, account_id, auto_publish, created_by, position,
                              group_id, group_rows, group_cols, group_index)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            status, caption, body.scheduledAt ?? null, body.targets ?? [], body.accountId ?? null,
            body.autoPublish ?? false, req.user!.sub, base + idx, groupId, rows, cols, idx,
          ],
        );
        const postId = r[0].id as string;
        await replaceMedia(client, postId, [slices[idx]]);
        created.push(postId);
      }
      return created;
    });
    return reply.code(201).send(await Promise.all(ids.map((id) => loadPost(id))));
  });

  // PATCH /posts/group/:groupId — met à jour un groupe puzzle (remplace les tranches en place)
  app.patch<{ Params: { groupId: string }; Body: GroupInput }>('/posts/group/:groupId', async (req, reply) => {
    const body = req.body ?? ({} as GroupInput);
    const rows = Math.trunc(body.rows);
    const cols = Math.trunc(body.cols);
    const slices = body.slices ?? [];
    if (!(rows >= 1 && cols >= 1) || rows * cols < 2) {
      return reply.code(400).send({ error: 'Cadre invalide (au moins 2 cellules).' });
    }
    if (slices.length !== rows * cols) {
      return reply.code(400).send({ error: `Attendu ${rows * cols} tranches, reçu ${slices.length}.` });
    }
    const status: PostStatus = body.scheduledAt ? 'scheduled' : 'draft';
    const ok = await withTransaction(async (client) => {
      const { rows: existing } = await client.query(
        'SELECT position FROM posts WHERE group_id = $1 ORDER BY group_index',
        [req.params.groupId],
      );
      if (!existing.length) return false;
      // On garde la position du groupe (le bloc ne saute pas dans la grille).
      const base = Math.min(...existing.map((r) => r.position as number));
      await client.query('DELETE FROM posts WHERE group_id = $1', [req.params.groupId]);
      for (let idx = 0; idx < slices.length; idx++) {
        const caption = idx === 0 ? (body.caption ?? '') : '';
        const { rows: r } = await client.query(
          `INSERT INTO posts (status, caption, scheduled_at, targets, account_id, auto_publish, created_by, position,
                              group_id, group_rows, group_cols, group_index)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id`,
          [
            status, caption, body.scheduledAt ?? null, body.targets ?? [], body.accountId ?? null,
            body.autoPublish ?? false, req.user!.sub, base + idx, req.params.groupId, rows, cols, idx,
          ],
        );
        await replaceMedia(client, r[0].id as string, [slices[idx]]);
      }
      return true;
    });
    if (!ok) return reply.code(404).send({ error: 'Groupe introuvable' });
    const { rows: sliceRows } = await query('SELECT id FROM posts WHERE group_id = $1 ORDER BY group_index', [req.params.groupId]);
    return reply.send(await Promise.all(sliceRows.map((r) => loadPost(r.id as string))));
  });

  // PATCH /posts/:id — mettre à jour
  app.patch<{ Params: { id: string }; Body: PostInput }>('/posts/:id', async (req, reply) => {
    const body = req.body ?? {};
    const { rows: existing } = await query('SELECT id FROM posts WHERE id = $1', [req.params.id]);
    if (!existing[0]) return reply.code(404).send({ error: 'Post introuvable' });

    await withTransaction(async (client) => {
      const sets: string[] = [];
      const vals: unknown[] = [];
      let i = 1;
      if (body.caption !== undefined) { sets.push(`caption = $${i++}`); vals.push(body.caption); }
      if (body.targets !== undefined) { sets.push(`targets = $${i++}`); vals.push(body.targets); }
      if (body.accountId !== undefined) { sets.push(`account_id = $${i++}`); vals.push(body.accountId); }
      if (body.autoPublish !== undefined) { sets.push(`auto_publish = $${i++}`); vals.push(body.autoPublish); }
      if (body.scheduledAt !== undefined) {
        sets.push(`scheduled_at = $${i++}`); vals.push(body.scheduledAt);
        sets.push(`status = $${i++}`); vals.push(body.scheduledAt ? 'scheduled' : 'draft');
        sets.push('reminder_sent_at = NULL');
      }
      if (body.status !== undefined && body.scheduledAt === undefined) {
        sets.push(`status = $${i++}`); vals.push(body.status);
      }
      sets.push('updated_at = now()');
      if (sets.length > 1) {
        vals.push(req.params.id);
        await client.query(`UPDATE posts SET ${sets.join(', ')} WHERE id = $${i}`, vals);
      }
      if (body.media !== undefined) await replaceMedia(client, req.params.id, body.media);
    });
    return loadPost(req.params.id);
  });

  // PATCH /posts/reorder — réagencer la grille (liste d'ids dans le nouvel ordre)
  app.patch<{ Body: { orderedIds?: string[] } }>('/posts/reorder', async (req, reply) => {
    const ids = req.body?.orderedIds;
    if (!Array.isArray(ids)) return reply.code(400).send({ error: 'orderedIds requis' });
    await withTransaction(async (client) => {
      for (let i = 0; i < ids.length; i++) {
        await client.query('UPDATE posts SET position = $1, updated_at = now() WHERE id = $2', [i, ids[i]]);
      }
    });
    return { ok: true };
  });

  // POST /posts/:id/publish — publie réellement sur les plateformes cibles (Graph API)
  app.post<{ Params: { id: string } }>('/posts/:id/publish', async (req, reply) => {
    const outcome = await publishPost(req.params.id);
    if ('error' in outcome) return reply.code(400).send({ error: outcome.error });
    return reply.code(outcome.ok ? 200 : 207).send(outcome);
  });

  // POST /posts/group/:groupId/publish — publie toutes les tranches d'un puzzle.
  // Ordre INVERSE (dernière tranche d'abord) : Instagram place le post le plus récent en haut à
  // gauche, donc en publiant de la fin vers le début la mosaïque se reconstitue dans le bon sens.
  // On s'arrête à la 1ʳᵉ vraie erreur (une tranche manquante au milieu casserait la mosaïque, et
  // re-publier sautera les tranches déjà postées).
  app.post<{ Params: { groupId: string } }>('/posts/group/:groupId/publish', async (req, reply) => {
    const { rows } = await query(
      'SELECT id FROM posts WHERE group_id = $1 ORDER BY group_index DESC',
      [req.params.groupId],
    );
    if (!rows.length) return reply.code(404).send({ error: 'Groupe introuvable' });
    const slices: { id: string; ok: boolean; skipped?: boolean; error?: string }[] = [];
    for (const r of rows) {
      const id = r.id as string;
      const outcome = await publishPost(id);
      if ('error' in outcome) {
        if (/déjà publié/i.test(outcome.error)) { slices.push({ id, ok: true, skipped: true }); continue; }
        slices.push({ id, ok: false, error: outcome.error });
        break;
      }
      if (!outcome.ok) {
        const msg = outcome.results.filter((x) => !x.ok).map((x) => `${x.platform} : ${x.error}`).join(' — ');
        slices.push({ id, ok: false, error: msg });
        break;
      }
      slices.push({ id, ok: true });
    }
    const ok = slices.every((s) => s.ok);
    return reply.code(ok ? 200 : 207).send({ ok, slices });
  });

  // DELETE /posts/:id — supprime le post (et tout son groupe puzzle, le cas échéant)
  app.delete<{ Params: { id: string } }>('/posts/:id', async (req, reply) => {
    const { rows } = await query('SELECT group_id FROM posts WHERE id = $1', [req.params.id]);
    if (!rows[0]) return reply.code(404).send({ error: 'Post introuvable' });
    const groupId = rows[0].group_id as string | null;
    // On récupère les clés Cellar AVANT suppression (post_media est effacé par la cascade FK),
    // pour effacer aussi les objets S3 (image, original, overlays, cadre, PNG cuit) — best-effort.
    const { rows: mediaRows } = groupId
      ? await query(
          'SELECT pm.s3_key, pm.original_s3_key, pm.edit_recipe FROM post_media pm JOIN posts p ON p.id = pm.post_id WHERE p.group_id = $1',
          [groupId],
        )
      : await query('SELECT s3_key, original_s3_key, edit_recipe FROM post_media WHERE post_id = $1', [req.params.id]);
    if (groupId) await query('DELETE FROM posts WHERE group_id = $1', [groupId]);
    else await query('DELETE FROM posts WHERE id = $1', [req.params.id]);
    for (const key of collectMediaKeys(mediaRows)) await deleteObject(key);
    return reply.code(204).send();
  });
}
