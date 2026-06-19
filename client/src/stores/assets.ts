import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api, uploadToS3 } from '@/api/client';
import type { Asset, AssetKind, PresignUploadResponse } from '@shared/types';

// Bibliothèque réutilisable de cadres (plein-format) et stickers (images libres).
export const useAssetsStore = defineStore('assets', () => {
  const assets = ref<Asset[]>([]);
  const loaded = ref(false);

  const frames = computed(() => assets.value.filter((a) => a.kind === 'frame'));
  const stickers = computed(() => assets.value.filter((a) => a.kind === 'sticker'));

  async function fetchAll(force = false): Promise<void> {
    if (loaded.value && !force) return;
    assets.value = await api.get<Asset[]>('/assets');
    loaded.value = true;
  }

  async function add(kind: AssetKind, file: File, name = ''): Promise<Asset> {
    const type = file.type || 'image/png';
    const { uploadUrl, s3Key } = await api.post<PresignUploadResponse>('/media/presign', { contentType: type });
    await uploadToS3(uploadUrl, file);
    const asset = await api.post<Asset>('/assets', { kind, name: name || file.name, s3Key });
    assets.value.unshift(asset);
    return asset;
  }

  async function remove(id: string): Promise<void> {
    await api.delete(`/assets/${id}`);
    assets.value = assets.value.filter((a) => a.id !== id);
  }

  async function rename(id: string, name: string): Promise<void> {
    const a = assets.value.find((x) => x.id === id);
    if (a) a.name = name; // MAJ optimiste
    await api.patch<Asset>(`/assets/${id}`, { name });
  }

  return { assets, frames, stickers, loaded, fetchAll, add, remove, rename };
});
