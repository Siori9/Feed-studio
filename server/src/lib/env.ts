import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variable d'environnement manquante : ${name}`);
  return v;
}

function optional(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

export const env = {
  port: Number(optional('PORT', '3000')),
  clientOrigin: optional('CLIENT_ORIGIN', 'http://localhost:5173'),

  databaseUrl: required('DATABASE_URL'),

  jwtSecret: required('JWT_SECRET'),
  tokenEncKey: required('TOKEN_ENC_KEY'),

  meta: {
    appId: optional('META_APP_ID', ''),
    appSecret: optional('META_APP_SECRET', ''),
    redirectUri: optional('META_REDIRECT_URI', 'http://localhost:3000/accounts/oauth/callback'),
    graphVersion: optional('META_GRAPH_VERSION', 'v21.0'),
  },

  vapid: {
    publicKey: optional('VAPID_PUBLIC_KEY', ''),
    privateKey: optional('VAPID_PRIVATE_KEY', ''),
    subject: optional('VAPID_SUBJECT', 'mailto:contact@example.com'),
  },

  cellar: {
    host: optional('CELLAR_ADDON_HOST', 'cellar-c2.services.clever-cloud.com'),
    keyId: optional('CELLAR_ADDON_KEY_ID', ''),
    keySecret: optional('CELLAR_ADDON_KEY_SECRET', ''),
    bucket: optional('CELLAR_BUCKET', 'feed-studio'),
  },
};

export function metaConfigured(): boolean {
  return Boolean(env.meta.appId && env.meta.appSecret);
}

export function cellarConfigured(): boolean {
  return Boolean(env.cellar.keyId && env.cellar.keySecret);
}

export function pushConfigured(): boolean {
  return Boolean(env.vapid.publicKey && env.vapid.privateKey);
}
