import Fastify from 'fastify';
import cors from '@fastify/cors';
import { env } from './lib/env.js';
import { authGuard } from './lib/auth.js';
import { migrate } from './db/migrate.js';
import { startScheduler } from './lib/scheduler.js';
import { authRoutes } from './routes/auth.js';
import { accountRoutes } from './routes/accounts.js';
import { feedRoutes } from './routes/feed.js';
import { postRoutes } from './routes/posts.js';
import { mediaRoutes } from './routes/media.js';
import { pushRoutes } from './routes/push.js';
import { assetRoutes } from './routes/assets.js';

async function main(): Promise<void> {
  await migrate();

  const app = Fastify({ logger: true, bodyLimit: 5 * 1024 * 1024 });

  await app.register(cors, {
    origin: env.clientOrigin === '*' ? true : env.clientOrigin.split(','),
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
  });

  // Garde d'authentification globale (routes publiques exemptées dans authGuard).
  app.addHook('preHandler', authGuard);

  app.get('/health', async () => ({ ok: true }));

  await app.register(authRoutes);
  await app.register(accountRoutes);
  await app.register(feedRoutes);
  await app.register(postRoutes);
  await app.register(mediaRoutes);
  await app.register(pushRoutes);
  await app.register(assetRoutes);

  startScheduler();

  await app.listen({ port: env.port, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
