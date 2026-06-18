import type { FastifyInstance } from 'fastify';
import { presignUpload } from '../lib/s3.js';
import type { PresignUploadResponse } from '../../../shared/types.js';

const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'];

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  // POST /media/presign — renvoie une URL d'upload direct vers Cellar.
  // Le client PUT ensuite le fichier sur uploadUrl, puis rattache s3Key au post.
  app.post<{ Body: { contentType?: string } }>('/media/presign', async (req, reply) => {
    const contentType = req.body?.contentType;
    if (!contentType || !ALLOWED.includes(contentType)) {
      return reply.code(400).send({ error: `contentType non supporté. Autorisés : ${ALLOWED.join(', ')}` });
    }
    try {
      const result = await presignUpload(contentType);
      return result satisfies PresignUploadResponse;
    } catch (err) {
      req.log.error(err);
      return reply.code(503).send({ error: 'Stockage S3 indisponible' });
    }
  });
}
