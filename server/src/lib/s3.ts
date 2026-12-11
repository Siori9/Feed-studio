import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { cellarConfigured, env } from './env.js';

// Cellar = stockage S3-compatible de Clever Cloud.
const client = new S3Client({
  region: 'us-east-1', // Cellar ignore la région mais le SDK l'exige
  endpoint: `https://${env.cellar.host}`,
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.cellar.keyId,
    secretAccessKey: env.cellar.keySecret,
  },
});

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

/** Génère une clé S3 unique + une URL présignée pour l'upload direct (PUT) depuis le client. */
export async function presignUpload(contentType: string): Promise<{ uploadUrl: string; s3Key: string }> {
  if (!cellarConfigured()) throw new Error('Cellar non configuré (CELLAR_ADDON_KEY_ID/SECRET).');
  const ext = EXT_BY_TYPE[contentType] ?? 'bin';
  const s3Key = `uploads/${randomUUID()}.${ext}`;
  const cmd = new PutObjectCommand({ Bucket: env.cellar.bucket, Key: s3Key, ContentType: contentType });
  const uploadUrl = await getSignedUrl(client, cmd, { expiresIn: 300 });
  return { uploadUrl, s3Key };
}

/**
 * Durée de validité des URL d'affichage. L'app reste souvent ouverte longtemps (PWA, onglet) :
 * avec 1 h, les vidéos devenaient noires (Firefox redemande la vidéo par morceaux et se voit
 * refuser l'URL expirée), alors que les images restaient visibles grâce au cache. 12 h couvre
 * une journée ; au-delà, le client recharge les posts au retour sur l'app.
 */
export const DISPLAY_URL_TTL_SECONDS = 12 * 3600;

/** URL présignée GET pour afficher un média (bucket privé). */
export async function presignDownload(s3Key: string, expiresIn = DISPLAY_URL_TTL_SECONDS): Promise<string> {
  const cmd = new GetObjectCommand({ Bucket: env.cellar.bucket, Key: s3Key });
  return getSignedUrl(client, cmd, { expiresIn });
}

/** Upload serveur direct d'un buffer (ex. vidéo transcodée) → renvoie la clé S3. */
export async function uploadBuffer(buffer: Buffer, contentType: string): Promise<string> {
  if (!cellarConfigured()) throw new Error('Cellar non configuré (CELLAR_ADDON_KEY_ID/SECRET).');
  const ext = EXT_BY_TYPE[contentType] ?? 'bin';
  const s3Key = `uploads/${randomUUID()}.${ext}`;
  await client.send(
    new PutObjectCommand({ Bucket: env.cellar.bucket, Key: s3Key, Body: buffer, ContentType: contentType }),
  );
  return s3Key;
}

/**
 * Télécharge une URL distante (ex. CDN Instagram/Facebook) et la ré-uploade dans Cellar.
 * Renvoie la clé S3, ou null en cas d'échec (URL expirée, réseau…). Sert à figer les médias
 * du feed dont les URLs CDN expirent.
 */
export async function mirrorRemoteToCellar(url: string): Promise<string | null> {
  if (!cellarConfigured() || !url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) return null;
    return await uploadBuffer(buffer, contentType);
  } catch {
    return null;
  }
}

/** Supprime un objet S3 (best-effort, ne lève pas). */
export async function deleteObject(s3Key: string): Promise<void> {
  if (!s3Key) return;
  try {
    await client.send(new DeleteObjectCommand({ Bucket: env.cellar.bucket, Key: s3Key }));
  } catch {
    /* best-effort */
  }
}

/** Télécharge un objet S3 en mémoire (buffer). */
export async function downloadBuffer(s3Key: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: env.cellar.bucket, Key: s3Key }));
  const body = res.Body as Readable;
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}
