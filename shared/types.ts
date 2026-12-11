// Types partagés entre le client (Vue) et le server (Fastify).
// Pas de dépendance runtime : uniquement des types/interfaces.

export type Platform = 'instagram' | 'facebook';
export type PostStatus = 'draft' | 'scheduled' | 'published';
export type MediaType = 'image' | 'video';
export type UserRole = 'admin' | 'member';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

/** Surimpression dans une recette d'édition (image ou vidéo + position dans le cadre). */
export interface EditRecipeOverlay {
  s3Key: string;
  /** URL présignée GET, ajoutée à la volée par le server. */
  url?: string;
  /** Type du média posé. Absent = 'image' (rétrocompat). Une vidéo posée n'est jouée qu'en aperçu (non aplatie). */
  mediaType?: MediaType;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cadre plein-format appliqué par-dessus la publication (recouvre tout le 4:5). */
export interface EditRecipeFrame {
  s3Key: string;
  url?: string;
}

/** Émoji posé sur l'image (texte, coords dans le cadre). */
export interface EditRecipeEmoji {
  char: string;
  x: number;
  y: number;
  size: number;
}

/** Édition non-destructive : actions rejouables sur l'image originale. */
export interface EditRecipe {
  rotation: number; // 0/90/180/270
  zoom: number;
  pan: { x: number; y: number };
  adj: { brightness: number; contrast: number; saturate: number };
  preset: 'none' | 'bw' | 'sepia' | 'vivid' | 'cool';
  overlays: EditRecipeOverlay[];
  /** Émojis posés sur l'image. */
  emojis?: EditRecipeEmoji[];
  /** Cadre plein-format par-dessus (null = aucun). */
  frame?: EditRecipeFrame | null;
  /** Couleur de fond visible quand l'image ne remplit pas le cadre (dézoom < 1). null/'' = aucun. */
  bg?: string | null;
  /** Recadrage normalisé (0..1) d'une vidéo : rectangle source affiché dans le cadre. */
  crop?: { x: number; y: number; w: number; h: number } | null;
  /** Découpe d'une vidéo (secondes) : lecture en boucle entre start et end. */
  trim?: { start: number; end: number } | null;
  /**
   * Ratio du cadre (largeur/hauteur) choisi pour cette publication. Absent = 3/4 (format
   * Instagram par défaut). Utilisé pour les formats Facebook (4:5, 1:1, 16:9, 3:4).
   */
  ratio?: number;
  /**
   * Bake vidéo (rempli à l'enregistrement) : clé S3 du PNG des calques statiques (overlays image
   * + émojis + cadre) que le serveur compose à la publication. null si aucun calque statique.
   */
  bakePngKey?: string | null;
  /** Durée (s) de la vidéo composée : borne la sortie ffmpeg à la publication. */
  bakeDurationSec?: number;
}

/** Bibliothèque réutilisable : cadre plein-format ou sticker libre. */
export type AssetKind = 'frame' | 'sticker';
export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  s3Key: string;
  /** URL présignée GET, ajoutée à la volée. */
  url?: string;
  createdAt: string;
}

export interface PostMedia {
  id: string;
  postId: string;
  s3Key: string;
  /** URL présignée GET, calculée à la volée par le server (non stockée). */
  url?: string;
  mediaType: MediaType;
  orderIndex: number;
  width: number | null;
  height: number | null;
  /** Image source (non éditée), pour l'édition non-destructive. */
  originalS3Key?: string | null;
  /** URL présignée de l'original, calculée à la volée. */
  originalUrl?: string;
  /** Recette d'édition rejouable (null si pas d'édition). */
  editRecipe?: EditRecipe | null;
}

export interface Post {
  id: string;
  status: PostStatus;
  caption: string;
  /** ISO string ; null tant que non planifié. */
  scheduledAt: string | null;
  /** Ordre dans la grille de prévisualisation (les plus petits = en haut). */
  position: number;
  targets: Platform[];
  /** Compte social (connexion) sur lequel publier. null = compte par défaut de la plateforme. */
  accountId: string | null;
  /** Publier automatiquement à l'heure prévue (sinon = simple rappel). */
  autoPublish: boolean;
  createdBy: string;
  publishedAt: string | null;
  /** Renseigné en Phase 2 après auto-publication via Graph API. */
  externalMediaId: string | null;
  createdAt: string;
  updatedAt: string;
  media: PostMedia[];
  /** Groupe « puzzle » (visuel réparti sur plusieurs posts). null = post standalone. */
  groupId: string | null;
  /** Dimensions du cadre puzzle (lignes × colonnes). */
  groupRows: number | null;
  groupCols: number | null;
  /** Position row-major de cette tranche dans le cadre (0 = haut-gauche). */
  groupIndex: number | null;
}

/** Élément du feed réel récupéré via Graph API et mis en cache. */
export interface PublishedItem {
  id: string;
  platform: Platform;
  externalId: string;
  mediaType: string;
  mediaUrl: string;
  thumbnailUrl: string | null;
  permalink: string | null;
  caption: string | null;
  postedAt: string;
  /** Date d'épinglage en tête du profil (indiqué dans l'app) — null si non épinglé. */
  pinnedAt: string | null;
}

/** Nombre maximal de publications épinglées sur un profil Instagram. */
export const MAX_PINNED_POSTS = 3;

/** Cellule de la grille : soit un post planifié, soit un post déjà publié (figé). */
export type GridCell =
  | { kind: 'planned'; post: Post }
  | { kind: 'published'; item: PublishedItem };

export type AccountKind = 'connected' | 'discovered';
export type DiscoverySource = 'business_discovery' | 'public';

export interface SocialAccount {
  id: string;
  platform: Platform;
  externalId: string;
  pageId: string | null;
  username: string | null;
  tokenExpiresAt: string | null;
  connectedBy: string;
  createdAt: string;
  kind: AccountKind;
  fullName: string | null;
  profilePicUrl: string | null;
  followersCount: number | null;
  mediaCount: number | null;
  biography: string | null;
  source: DiscoverySource | null;
  /** Dernière erreur de jeton constatée (expiré, révoqué…) — null si la connexion fonctionne. */
  tokenError: string | null;
  tokenErrorAt: string | null;
}

/** Résultat du diagnostic d'un jeton Meta collé. */
export interface TokenDiagnosis {
  ok: boolean;
  grantedScopes: string[];
  missingScopes: string[];
  declinedScopes: string[];
  pages: { name: string; hasInstagram: boolean }[];
  verdict: string;
  advice: string[];
}

export interface PresignUploadResponse {
  uploadUrl: string;
  s3Key: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
