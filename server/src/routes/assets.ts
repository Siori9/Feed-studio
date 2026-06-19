import type { FastifyInstance } from 'fastify';
import { query } from '../db/pool.js';
import { presignDownload } from '../lib/s3.js';
import { mapAsset } from '../lib/mappers.js';
import type { AssetKind } from '../../../shared/types.js';

// Bibliothèque réutilisable de cadres (plein-format) et stickers (images libres).

export async function assetRoutes(app: FastifyInstance): Promise<void> {
  // GET /assets[?kind=frame|sticker] — liste avec URLs présignées
  app.get<{ Querystring: { kind?: AssetKind } }>('/assets', async (req) => {
    const { kind } = req.query;
    const { rows } = kind
      ? await query('SELECT * FROM assets WHERE kind = $1 ORDER BY created_at DESC', [kind])
      : await query('SELECT * FROM assets ORDER BY created_at DESC');
    return Promise.all(
      rows.map(async (r) => ({ ...mapAsset(r), url: await presignDownload(r.s3_key as string) })),
    );
  });

  // POST /assets — enregistre une image déjà uploadée (via /media/presign) dans la biblio
  app.post<{ Body: { kind?: AssetKind; name?: string; s3Key?: string } }>('/assets', async (req, reply) => {
    const { kind, name, s3Key } = req.body ?? {};
    if (!s3Key || (kind !== 'frame' && kind !== 'sticker')) {
      return reply.code(400).send({ error: "kind ('frame'|'sticker') et s3Key requis" });
    }
    const { rows } = await query(
      `INSERT INTO assets (kind, name, s3_key, created_by) VALUES ($1, $2, $3, $4) RETURNING *`,
      [kind, name ?? '', s3Key, req.user!.sub],
    );
    return reply.code(201).send({ ...mapAsset(rows[0]), url: await presignDownload(s3Key) });
  });

  // PATCH /assets/:id — renommer
  app.patch<{ Params: { id: string }; Body: { name?: string } }>('/assets/:id', async (req, reply) => {
    const { rows } = await query(
      'UPDATE assets SET name = $1 WHERE id = $2 RETURNING *',
      [req.body?.name ?? '', req.params.id],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'Asset introuvable' });
    return { ...mapAsset(rows[0]), url: await presignDownload(rows[0].s3_key as string) };
  });

  // DELETE /assets/:id
  app.delete<{ Params: { id: string } }>('/assets/:id', async (req, reply) => {
    await query('DELETE FROM assets WHERE id = $1', [req.params.id]);
    return reply.code(204).send();
  });
}
