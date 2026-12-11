import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';
import type { Platform, PublishedItem, SocialAccount, TokenDiagnosis } from '@shared/types';

export const useFeedStore = defineStore('feed', () => {
  const published = ref<PublishedItem[]>([]);
  const accounts = ref<SocialAccount[]>([]);
  const loading = ref(false);

  // Dernière sélection de la grille (plateforme + compte), persistée entre navigations/recharges.
  const lastPlatform = ref<Platform>((localStorage.getItem('grid.platform') as Platform) || 'instagram');
  const lastAccountId = ref<string>(localStorage.getItem('grid.accountId') || '');
  function setSelection(platform: Platform, accountId: string): void {
    lastPlatform.value = platform;
    lastAccountId.value = accountId;
    localStorage.setItem('grid.platform', platform);
    localStorage.setItem('grid.accountId', accountId);
  }

  async function fetchAccounts(): Promise<void> {
    accounts.value = await api.get<SocialAccount[]>('/accounts');
  }

  // Jeton de séquence : deux changements rapides de plateforme/compte lancent deux requêtes ;
  // seule la plus récente a le droit d'écrire dans `published` (sinon une réponse lente
  // écrase la récente et la grille affiche le mauvais feed).
  let feedSeq = 0;

  /** Feed d'un compte précis (ou du compte principal de la plateforme). */
  async function fetchFeed(platform: Platform, accountId?: string, refresh = false): Promise<void> {
    const seq = ++feedSeq;
    loading.value = true;
    try {
      const qs = new URLSearchParams();
      if (accountId) qs.set('accountId', accountId);
      if (refresh) qs.set('refresh', '1');
      const suffix = qs.toString() ? `?${qs}` : '';
      const data = await api.get<PublishedItem[]>(`/feed/${platform}${suffix}`);
      if (seq === feedSeq) published.value = data; // ignore une réponse périmée
    } finally {
      if (seq === feedSeq) loading.value = false;
    }
  }

  /** Épingle / désépingle une publication dans l'aperçu (mise à jour locale + serveur). */
  async function setPinned(itemId: string, pinned: boolean): Promise<void> {
    await api.put(`/feed/items/${itemId}/pin`, { pinned });
    const item = published.value.find((i) => i.id === itemId);
    if (item) item.pinnedAt = pinned ? new Date().toISOString() : null;
  }

  async function startMetaOAuth(): Promise<void> {
    const { url } = await api.get<{ url: string }>('/accounts/oauth/start');
    window.location.href = url;
  }

  /** Connexion du compte Pro via un jeton collé. */
  async function connectWithToken(token: string): Promise<{ username: string; page: string }> {
    const res = await api.post<{ ok: boolean; username: string; page: string }>('/accounts/token', { token });
    await fetchAccounts();
    return res;
  }

  /** Diagnostique un jeton collé (permissions, pages, compte IG lié). */
  async function diagnoseToken(token: string): Promise<TokenDiagnosis> {
    return api.post<TokenDiagnosis>('/accounts/diagnose', { token });
  }

  async function disconnect(id: string): Promise<void> {
    await api.delete(`/accounts/${id}`);
    accounts.value = accounts.value.filter((a) => a.id !== id);
  }

  return {
    published, accounts, loading, lastPlatform, lastAccountId, setSelection,
    fetchAccounts, fetchFeed, setPinned, startMetaOAuth, connectWithToken, diagnoseToken, disconnect,
  };
});
