import { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand, S3Client } from '@aws-sdk/client-s3';
import { cellarConfigured, env } from '../lib/env.js';

// Crée le bucket Cellar (s'il n'existe pas) et pose la politique CORS pour l'upload
// direct depuis le navigateur. Usage : npm run ensure-bucket --prefix server

const client = new S3Client({
  region: 'us-east-1',
  endpoint: `https://${env.cellar.host}`,
  forcePathStyle: true,
  credentials: { accessKeyId: env.cellar.keyId, secretAccessKey: env.cellar.keySecret },
});

async function main(): Promise<void> {
  if (!cellarConfigured()) throw new Error('Cellar non configuré (CELLAR_ADDON_KEY_ID/SECRET).');
  const Bucket = env.cellar.bucket;

  // 1. Bucket
  try {
    await client.send(new HeadBucketCommand({ Bucket }));
    console.log(`Bucket « ${Bucket} » existe déjà ✅`);
  } catch {
    await client.send(new CreateBucketCommand({ Bucket }));
    console.log(`Bucket « ${Bucket} » créé ✅`);
  }

  // 2. CORS — autorise les uploads PUT directs depuis les origines clientes
  const origins = env.clientOrigin.split(',').map((o) => o.trim()).filter(Boolean);
  await client.send(new PutBucketCorsCommand({
    Bucket,
    CORSConfiguration: {
      CORSRules: [{
        AllowedMethods: ['GET', 'PUT', 'HEAD'],
        AllowedOrigins: origins,
        AllowedHeaders: ['*'],
        ExposeHeaders: ['ETag'],
        MaxAgeSeconds: 3000,
      }],
    },
  }));
  console.log(`CORS appliqué pour : ${origins.join(', ')} ✅`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Erreur Cellar :', (err as Error).message);
    process.exit(1);
  });
