import type { Asset, Post, PostMedia, PublishedItem, SocialAccount, User } from '../../../shared/types.js';

export function mapAsset(r: Record<string, unknown>): Asset {
  return {
    id: r.id as string,
    kind: r.kind as Asset['kind'],
    name: (r.name as string) ?? '',
    s3Key: r.s3_key as string,
    createdAt: (r.created_at as Date).toISOString(),
  };
}

// Conversion des lignes Postgres (snake_case) vers les types partagés (camelCase).

export function mapUser(r: Record<string, unknown>): User {
  return {
    id: r.id as string,
    email: r.email as string,
    displayName: r.display_name as string,
    role: r.role as User['role'],
    createdAt: (r.created_at as Date).toISOString(),
  };
}

export function mapMedia(r: Record<string, unknown>): PostMedia {
  return {
    id: r.id as string,
    postId: r.post_id as string,
    s3Key: r.s3_key as string,
    mediaType: r.media_type as PostMedia['mediaType'],
    orderIndex: r.order_index as number,
    width: (r.width as number) ?? null,
    height: (r.height as number) ?? null,
    originalS3Key: (r.original_s3_key as string) ?? null,
    editRecipe: (r.edit_recipe as PostMedia['editRecipe']) ?? null,
  };
}

export function mapPost(r: Record<string, unknown>, media: PostMedia[] = []): Post {
  return {
    id: r.id as string,
    status: r.status as Post['status'],
    caption: r.caption as string,
    scheduledAt: r.scheduled_at ? (r.scheduled_at as Date).toISOString() : null,
    position: r.position as number,
    targets: (r.targets as Post['targets']) ?? [],
    accountId: (r.account_id as string) ?? null,
    autoPublish: (r.auto_publish as boolean) ?? false,
    createdBy: r.created_by as string,
    publishedAt: r.published_at ? (r.published_at as Date).toISOString() : null,
    externalMediaId: (r.external_media_id as string) ?? null,
    createdAt: (r.created_at as Date).toISOString(),
    updatedAt: (r.updated_at as Date).toISOString(),
    media,
    groupId: (r.group_id as string) ?? null,
    groupRows: (r.group_rows as number) ?? null,
    groupCols: (r.group_cols as number) ?? null,
    groupIndex: (r.group_index as number) ?? null,
  };
}

export function mapAccount(r: Record<string, unknown>): SocialAccount {
  return {
    id: r.id as string,
    platform: r.platform as SocialAccount['platform'],
    externalId: r.external_id as string,
    pageId: (r.page_id as string) ?? null,
    username: (r.username as string) ?? null,
    tokenExpiresAt: r.token_expires_at ? (r.token_expires_at as Date).toISOString() : null,
    connectedBy: r.connected_by as string,
    createdAt: (r.created_at as Date).toISOString(),
    kind: (r.kind as SocialAccount['kind']) ?? 'connected',
    fullName: (r.full_name as string) ?? null,
    profilePicUrl: (r.profile_pic_url as string) ?? null,
    followersCount: (r.followers_count as number) ?? null,
    mediaCount: (r.media_count as number) ?? null,
    biography: (r.biography as string) ?? null,
    source: (r.source as SocialAccount['source']) ?? null,
    tokenError: (r.token_error as string) ?? null,
    tokenErrorAt: r.token_error_at ? (r.token_error_at as Date).toISOString() : null,
  };
}

export function mapPublished(r: Record<string, unknown>, platform: PublishedItem['platform']): PublishedItem {
  return {
    id: r.id as string,
    platform,
    externalId: r.external_id as string,
    mediaType: r.media_type as string,
    mediaUrl: r.media_url as string,
    thumbnailUrl: (r.thumbnail_url as string) ?? null,
    permalink: (r.permalink as string) ?? null,
    caption: (r.caption as string) ?? null,
    postedAt: (r.posted_at as Date).toISOString(),
    pinnedAt: r.pinned_at ? (r.pinned_at as Date).toISOString() : null,
  };
}
