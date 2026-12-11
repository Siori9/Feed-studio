import { env } from './env.js';

// Wrapper minimal de l'Instagram Graph API (compte Pro lié à une Page FB).
// Flux : Facebook Login -> token courte durée -> token longue durée (~60j)
//        -> Page + instagram_business_account -> lecture des médias.

const GRAPH = (path: string) => `https://graph.facebook.com/${env.meta.graphVersion}/${path}`;

// Permissions requises : lecture du feed + PUBLICATION (Instagram + Page Facebook).
// La publication est active (endpoint « Publier » + auto-publication du scheduler), donc le
// jeton doit porter instagram_content_publish et pages_manage_posts — sinon Graph API refuse.
export const REQUIRED_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'business_management',
];
export const OAUTH_SCOPES = REQUIRED_SCOPES.join(',');

export interface MetaConnection {
  igUserId: string;
  igUsername: string;
  igName: string | null;
  igProfilePicUrl: string | null;
  igFollowersCount: number | null;
  igMediaCount: number | null;
  igBiography: string | null;
  pageId: string;
  pageName: string;
  pageAccessToken: string;
  expiresAt: Date | null;
}

export interface IgProfile {
  username: string;
  name: string | null;
  profilePicUrl: string | null;
  followersCount: number | null;
  mediaCount: number | null;
  biography: string | null;
}

/** Profil public du compte Instagram Business (photo, nom, compteurs). */
export async function fetchInstagramProfile(igUserId: string, token: string): Promise<IgProfile> {
  const p = await graphGet<{
    username: string;
    name?: string;
    profile_picture_url?: string;
    followers_count?: number;
    media_count?: number;
    biography?: string;
  }>(igUserId, {
    access_token: token,
    fields: 'username,name,profile_picture_url,followers_count,media_count,biography',
  });
  return {
    username: p.username,
    name: p.name ?? null,
    profilePicUrl: p.profile_picture_url ?? null,
    followersCount: p.followers_count ?? null,
    mediaCount: p.media_count ?? null,
    biography: p.biography ?? null,
  };
}

/**
 * Erreur renvoyée par la Graph API, avec son code Meta : permet de distinguer un jeton
 * mort (expiré, révoqué, app supprimée…) d'une erreur passagère ou de permission.
 */
export class GraphApiError extends Error {
  constructor(message: string, readonly code?: number, readonly subcode?: number, readonly type?: string) {
    super(`Graph API: ${message}`);
    this.name = 'GraphApiError';
  }
}

type GraphErrorBody = { error?: { message?: string; code?: number; error_subcode?: number; type?: string } };

function graphError(json: unknown, fallback: string): GraphApiError {
  const e = (json as GraphErrorBody).error;
  return new GraphApiError(e?.message ?? fallback, e?.code, e?.error_subcode, e?.type);
}

/**
 * Vrai si l'erreur signifie que le jeton n'est plus utilisable et qu'il faut reconnecter
 * le compte : 190 (jeton invalide/expiré/révoqué), 102 (session), 101 (app invalide ou
 * supprimée). Les erreurs de permission (10, 200…) ou de quota ne comptent pas.
 */
export function isTokenError(err: unknown): err is GraphApiError {
  if (!(err instanceof GraphApiError)) return false;
  if (err.code === 190 || err.code === 102 || err.code === 101) return true;
  return err.type === 'OAuthException'
    && /access token|session has (expired|been invalidated)|validating application/i.test(err.message);
}

/**
 * Date d'expiration réelle d'un jeton, lue via debug_token (nécessite l'app Meta configurée).
 * null = n'expire jamais (cas des jetons de Page issus d'un jeton longue durée),
 * undefined = inconnue (app non configurée, jeton d'une autre app, erreur…).
 */
export async function fetchTokenExpiry(token: string): Promise<Date | null | undefined> {
  if (!env.meta.appId || !env.meta.appSecret) return undefined;
  try {
    const r = await graphGet<{ data?: { is_valid?: boolean; expires_at?: number; data_access_expires_at?: number } }>(
      'debug_token',
      { input_token: token, access_token: `${env.meta.appId}|${env.meta.appSecret}` },
    );
    const d = r.data;
    if (!d?.is_valid) return undefined; // l'invalidité est détectée par les vrais appels, pas ici
    // expires_at = 0 → jeton permanent. On retient aussi la fin d'accès aux données (~90 j),
    // au-delà de laquelle Meta refuse les lectures même avec un jeton « permanent ».
    const candidates = [d.expires_at, d.data_access_expires_at].filter((t): t is number => !!t && t > 0);
    return candidates.length ? new Date(Math.min(...candidates) * 1000) : null;
  } catch {
    return undefined;
  }
}

async function graphGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(GRAPH(path));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url);
  const json = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok || (json as { error?: unknown }).error) {
    throw graphError(json, res.statusText);
  }
  return json;
}

async function graphPost<T>(path: string, params: Record<string, string>): Promise<T> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) body.set(k, v);
  const res = await fetch(GRAPH(path), { method: 'POST', body });
  const json = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok || (json as { error?: unknown }).error) {
    throw graphError(json, res.statusText);
  }
  return json;
}

/** Variante multipart de graphPost : permet de joindre un fichier (ex. `thumb` d'une vidéo FB). */
async function graphPostMultipart<T>(
  path: string,
  params: Record<string, string>,
  files: Record<string, { data: Buffer; filename: string; contentType: string }>,
): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.set(k, v);
  for (const [k, f] of Object.entries(files)) {
    form.set(k, new Blob([new Uint8Array(f.data)], { type: f.contentType }), f.filename);
  }
  const res = await fetch(GRAPH(path), { method: 'POST', body: form });
  const json = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok || (json as { error?: unknown }).error) {
    throw graphError(json, res.statusText);
  }
  return json;
}

/** Un média à publier : URL publiquement accessible (présignée Cellar) + type. */
export interface PublishMedia {
  url: string;
  type: 'image' | 'video';
  /** Offset (ms) de l'image de couverture du Reel (sinon Instagram prend la 1ʳᵉ image). */
  thumbOffsetMs?: number;
  /**
   * Image de couverture (JPEG) extraite au milieu de la vidéo. Facebook n'a pas de
   * `thumb_offset` : on uploade directement cette image via le paramètre `thumb`.
   */
  coverJpeg?: Buffer;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Les conteneurs vidéo Instagram sont traités (transcodés) de façon asynchrone :
 * il faut attendre `status_code === FINISHED` avant de publier. On interroge le
 * conteneur jusqu'à ce qu'il soit prêt (ou en échec / délai dépassé).
 */
async function waitForContainerReady(
  containerId: string,
  token: string,
  { timeoutMs = 5 * 60_000, intervalMs = 3000 } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = await graphGet<{ status_code?: string; status?: string }>(containerId, {
      access_token: token,
      fields: 'status_code,status',
    });
    if (s.status_code === 'FINISHED') return;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
      throw new Error(`Traitement du média échoué (${s.status ?? s.status_code}).`);
    }
    if (Date.now() > deadline) throw new Error('Délai de traitement du média dépassé.');
    await sleep(intervalMs);
  }
}

/** Crée un conteneur média Instagram (item simple ou enfant de carrousel). */
async function createIgContainer(
  igUserId: string,
  token: string,
  m: PublishMedia,
  extra: Record<string, string>,
): Promise<string> {
  // Une vidéo de feed autonome doit passer en REELS (l'API a déprécié media_type=VIDEO
  // pour le feed) ; en enfant de carrousel, elle reste media_type=VIDEO.
  const isCarouselItem = extra.is_carousel_item === 'true';
  // Couverture du Reel : une image représentative (mi-vidéo) plutôt que la 1ʳᵉ image (souvent
  // une amorce statique → la vignette du feed semble « vide »).
  const cover: Record<string, string> = m.thumbOffsetMs != null ? { thumb_offset: String(Math.round(m.thumbOffsetMs)) } : {};
  const params: Record<string, string> =
    m.type === 'video'
      ? isCarouselItem
        ? { media_type: 'VIDEO', video_url: m.url, ...extra }
        : { media_type: 'REELS', video_url: m.url, share_to_feed: 'true', ...cover, ...extra }
      : { image_url: m.url, ...extra };
  const c = await graphPost<{ id: string }>(`${igUserId}/media`, { ...params, access_token: token });
  return c.id;
}

/**
 * Publie sur Instagram (image, vidéo/Reel, ou carrousel mixte). Les URLs doivent
 * être publiquement accessibles (URLs présignées Cellar). Nécessite la permission
 * instagram_content_publish. Renvoie l'id du média publié.
 */
export async function publishInstagram(
  igUserId: string,
  token: string,
  media: PublishMedia[],
  caption: string,
): Promise<string> {
  if (!media.length) throw new Error('Aucun média à publier.');
  let creationId: string;
  if (media.length === 1) {
    creationId = await createIgContainer(igUserId, token, media[0], { caption });
  } else {
    const children: string[] = [];
    for (const m of media) {
      const childId = await createIgContainer(igUserId, token, m, { is_carousel_item: 'true' });
      // Les enfants vidéo sont transcodés : on attend chacun avant de composer le carrousel.
      if (m.type === 'video') await waitForContainerReady(childId, token);
      children.push(childId);
    }
    const c = await graphPost<{ id: string }>(`${igUserId}/media`, {
      media_type: 'CAROUSEL',
      children: children.join(','),
      caption,
      access_token: token,
    });
    creationId = c.id;
  }
  // Le conteneur (REELS comme CAROUSEL) peut encore être en cours de traitement.
  await waitForContainerReady(creationId, token);
  const pub = await graphPost<{ id: string }>(`${igUserId}/media_publish`, {
    creation_id: creationId,
    access_token: token,
  });
  return pub.id;
}

/**
 * Publie un média (photo, vidéo ou plusieurs photos) sur la Page Facebook.
 * Nécessite la permission pages_manage_posts. Renvoie l'id du post.
 */
export async function publishFacebookMedia(
  pageId: string,
  token: string,
  media: PublishMedia[],
  message: string,
): Promise<string> {
  if (!media.length) throw new Error('Aucun média à publier.');
  if (media.length === 1) {
    const m = media[0];
    if (m.type === 'video') {
      // Les vidéos passent par l'endpoint /videos (upload par URL). Couverture : une image
      // au milieu de la vidéo (paramètre `thumb`, multipart) plutôt que la 1ʳᵉ frame.
      const params = { file_url: m.url, description: message, access_token: token };
      const r = m.coverJpeg
        ? await graphPostMultipart<{ id: string }>(`${pageId}/videos`, params, {
            thumb: { data: m.coverJpeg, filename: 'cover.jpg', contentType: 'image/jpeg' },
          })
        : await graphPost<{ id: string }>(`${pageId}/videos`, params);
      return r.id;
    }
    const r = await graphPost<{ id: string; post_id?: string }>(`${pageId}/photos`, {
      url: m.url,
      caption: message,
      access_token: token,
    });
    return r.post_id ?? r.id;
  }
  // Carrousel : Facebook ne mélange pas photos et vidéos dans un post /feed via
  // attached_media. On gère donc le multi-photos ; une vidéo dans le lot doit être
  // publiée seule.
  if (media.some((m) => m.type === 'video')) {
    throw new Error('Facebook : une vidéo doit être publiée seule (pas en carrousel).');
  }
  const fbids: string[] = [];
  for (const m of media) {
    const ph = await graphPost<{ id: string }>(`${pageId}/photos`, {
      url: m.url,
      published: 'false',
      access_token: token,
    });
    fbids.push(ph.id);
  }
  const attached = fbids.map((id) => ({ media_fbid: id }));
  const r = await graphPost<{ id: string }>(`${pageId}/feed`, {
    message,
    attached_media: JSON.stringify(attached),
    access_token: token,
  });
  return r.id;
}

/** URL d'autorisation Facebook Login à ouvrir côté client. */
export function buildAuthUrl(state: string): string {
  const url = new URL(`https://www.facebook.com/${env.meta.graphVersion}/dialog/oauth`);
  url.searchParams.set('client_id', env.meta.appId);
  url.searchParams.set('redirect_uri', env.meta.redirectUri);
  url.searchParams.set('scope', OAUTH_SCOPES);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  return url.toString();
}

/** Échange le code OAuth contre un token utilisateur, puis le passe en longue durée. */
async function exchangeCodeForLongLivedToken(code: string): Promise<{ token: string; expiresIn: number }> {
  const short = await graphGet<{ access_token: string }>('oauth/access_token', {
    client_id: env.meta.appId,
    client_secret: env.meta.appSecret,
    redirect_uri: env.meta.redirectUri,
    code,
  });
  const long = await graphGet<{ access_token: string; expires_in: number }>('oauth/access_token', {
    grant_type: 'fb_exchange_token',
    client_id: env.meta.appId,
    client_secret: env.meta.appSecret,
    fb_exchange_token: short.access_token,
  });
  return { token: long.access_token, expiresIn: long.expires_in ?? 60 * 24 * 3600 };
}

/** À partir du code OAuth, résout la Page FB + le compte Instagram Business lié. */
export async function resolveConnection(code: string): Promise<MetaConnection> {
  const { token: userToken, expiresIn } = await exchangeCodeForLongLivedToken(code);
  return resolveFromUserToken(userToken, expiresIn);
}

/**
 * À partir d'un token utilisateur (collé manuellement ou issu de l'OAuth), résout la Page
 * Facebook + le compte Instagram Business lié. Si le token est de courte durée et que l'app
 * est configurée, on tente de le convertir en longue durée.
 */
export async function resolveFromUserToken(userTokenInput: string, expiresInInput?: number): Promise<MetaConnection> {
  let userToken = userTokenInput;
  let expiresIn = expiresInInput ?? 60 * 24 * 3600;

  // Tentative d'extension en longue durée (silencieuse si l'app n'est pas configurée).
  if (expiresInInput === undefined && env.meta.appId && env.meta.appSecret) {
    try {
      const long = await graphGet<{ access_token: string; expires_in: number }>('oauth/access_token', {
        grant_type: 'fb_exchange_token',
        client_id: env.meta.appId,
        client_secret: env.meta.appSecret,
        fb_exchange_token: userToken,
      });
      userToken = long.access_token;
      expiresIn = long.expires_in ?? expiresIn;
    } catch {
      /* le token reste tel quel */
    }
  }

  const pages = await graphGet<{ data: { id: string; name: string; access_token: string }[] }>('me/accounts', {
    access_token: userToken,
    fields: 'id,name,access_token',
  });
  const page = pages.data[0];
  if (!page) throw new Error('Aucune Page Facebook accessible avec ce compte.');

  const ig = await graphGet<{ instagram_business_account?: { id: string }; name: string }>(page.id, {
    access_token: page.access_token,
    fields: 'instagram_business_account,name',
  });
  if (!ig.instagram_business_account) {
    throw new Error('Aucun compte Instagram Business lié à cette Page.');
  }
  const igUserId = ig.instagram_business_account.id;
  const profile = await fetchInstagramProfile(igUserId, page.access_token);

  return {
    igUserId,
    igUsername: profile.username,
    igName: profile.name,
    igProfilePicUrl: profile.profilePicUrl,
    igFollowersCount: profile.followersCount,
    igMediaCount: profile.mediaCount,
    igBiography: profile.biography,
    pageId: page.id,
    pageName: page.name,
    pageAccessToken: page.access_token,
    expiresAt: new Date(Date.now() + expiresIn * 1000),
  };
}

/** Permissions réellement accordées/refusées pour ce jeton (me/permissions). */
export async function fetchGrantedPermissions(
  userToken: string,
): Promise<{ granted: string[]; declined: string[] }> {
  const res = await graphGet<{ data: { permission: string; status: string }[] }>('me/permissions', {
    access_token: userToken,
  });
  const granted: string[] = [];
  const declined: string[] = [];
  for (const p of res.data) (p.status === 'granted' ? granted : declined).push(p.permission);
  return { granted, declined };
}

export interface PageOverview {
  id: string;
  name: string;
  hasInstagram: boolean;
}

/** Liste les Pages accessibles + indique si un compte Instagram Business y est lié. */
export async function fetchPagesOverview(userToken: string): Promise<PageOverview[]> {
  const res = await graphGet<{
    data: { id: string; name: string; instagram_business_account?: { id: string } }[];
  }>('me/accounts', { access_token: userToken, fields: 'name,instagram_business_account' });
  return res.data.map((p) => ({ id: p.id, name: p.name, hasInstagram: !!p.instagram_business_account }));
}

export interface RawMedia {
  id: string;
  caption?: string;
  media_type: string;
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
  timestamp: string;
}

/** Récupère les derniers médias publiés sur Instagram. */
export async function fetchInstagramMedia(igUserId: string, token: string, limit = 50): Promise<RawMedia[]> {
  const res = await graphGet<{ data: RawMedia[] }>(`${igUserId}/media`, {
    access_token: token,
    fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp',
    limit: String(limit),
  });
  return res.data;
}

export interface RawFbPost {
  id: string;
  message?: string;
  full_picture?: string;
  permalink_url?: string;
  created_time: string;
}

/** Récupère les publications de la Page Facebook. */
export async function fetchFacebookPosts(pageId: string, token: string, limit = 50): Promise<RawFbPost[]> {
  const res = await graphGet<{ data: RawFbPost[] }>(`${pageId}/published_posts`, {
    access_token: token,
    fields: 'id,message,full_picture,permalink_url,created_time',
    limit: String(limit),
  });
  return res.data;
}
