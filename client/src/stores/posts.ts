import { acceptHMRUpdate, defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';
import type { EditRecipe, Post } from '@shared/types';

export interface PostPayload {
  caption?: string;
  targets?: Post['targets'];
  accountId?: string | null;
  scheduledAt?: string | null;
  status?: Post['status'];
  autoPublish?: boolean;
  media?: {
    s3Key: string;
    mediaType?: 'image' | 'video';
    orderIndex?: number;
    width?: number | null;
    height?: number | null;
    originalS3Key?: string | null;
    editRecipe?: EditRecipe | null;
  }[];
}

export interface GroupPayload {
  caption?: string;
  targets?: Post['targets'];
  accountId?: string | null;
  scheduledAt?: string | null;
  autoPublish?: boolean;
  rows: number;
  cols: number;
  slices: { s3Key: string; width?: number | null; height?: number | null; originalS3Key?: string | null; editRecipe?: EditRecipe | null }[];
}

export const usePostsStore = defineStore('posts', () => {
  const posts = ref<Post[]>([]);
  const loading = ref(false);

  async function fetchAll(): Promise<void> {
    loading.value = true;
    try {
      posts.value = await api.get<Post[]>('/posts');
    } finally {
      loading.value = false;
    }
  }

  async function get(id: string): Promise<Post> {
    return api.get<Post>(`/posts/${id}`);
  }

  async function create(payload: PostPayload): Promise<Post> {
    const post = await api.post<Post>('/posts', payload);
    posts.value.push(post);
    return post;
  }

  /** Crée un groupe « puzzle » : N publications liées à partir d'un visuel découpé. */
  async function createGroup(payload: GroupPayload): Promise<Post[]> {
    const created = await api.post<Post[]>('/posts/group', payload);
    posts.value.push(...created);
    return created;
  }

  /** Met à jour un groupe « puzzle » existant (remplace ses tranches, garde sa position). */
  async function updateGroup(groupId: string, payload: GroupPayload): Promise<Post[]> {
    const updated = await api.patch<Post[]>(`/posts/group/${groupId}`, payload);
    await fetchAll(); // les tranches ont de nouveaux ids
    return updated;
  }

  async function update(id: string, payload: PostPayload): Promise<Post> {
    const post = await api.patch<Post>(`/posts/${id}`, payload);
    const idx = posts.value.findIndex((p) => p.id === id);
    if (idx >= 0) posts.value[idx] = post;
    return post;
  }

  async function remove(id: string): Promise<void> {
    await api.delete(`/posts/${id}`);
    // Le serveur supprime tout le groupe puzzle si le post en fait partie : on retire donc
    // aussi ses tranches sœurs de l'état local (sinon elles restent affichées, périmées).
    const groupId = posts.value.find((p) => p.id === id)?.groupId ?? null;
    posts.value = posts.value.filter((p) => p.id !== id && (!groupId || p.groupId !== groupId));
  }

  /** Publie réellement le post sur ses plateformes cibles (Graph API). */
  async function publish(id: string): Promise<{
    ok: boolean;
    results: { platform: Post['targets'][number]; ok: boolean; id?: string; error?: string }[];
  }> {
    const res = await api.post<{ ok: boolean; results: { platform: Post['targets'][number]; ok: boolean; id?: string; error?: string }[] }>(
      `/posts/${id}/publish`,
      {},
    );
    await fetchAll();
    return res;
  }

  /** Publie toutes les tranches d'un puzzle (serveur : ordre inverse pour la mosaïque). */
  async function publishGroup(groupId: string): Promise<{
    ok: boolean;
    slices: { id: string; ok: boolean; skipped?: boolean; error?: string }[];
  }> {
    const res = await api.post<{ ok: boolean; slices: { id: string; ok: boolean; skipped?: boolean; error?: string }[] }>(
      `/posts/group/${groupId}/publish`,
      {},
    );
    await fetchAll();
    return res;
  }

  /** Persiste le nouvel ordre de la grille (MAJ optimiste des positions locales). */
  async function reorder(orderedIds: string[]): Promise<void> {
    orderedIds.forEach((pid, i) => {
      const p = posts.value.find((x) => x.id === pid);
      if (p) p.position = i;
    });
    try {
      await api.patch('/posts/reorder', { orderedIds });
    } catch (err) {
      // Échec de persistance : on resynchronise depuis le serveur pour ne pas garder un ordre divergent.
      await fetchAll();
      throw err;
    }
  }

  return { posts, loading, fetchAll, get, create, createGroup, updateGroup, update, remove, reorder, publish, publishGroup };
});

// HMR : recharge le store à chaud (sinon une instance déjà montée ignore les nouvelles méthodes).
if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(usePostsStore, import.meta.hot));
