<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { RouterView, useRoute } from 'vue-router';
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { usePostsStore } from '@/stores/posts';
import { useFeedStore } from '@/stores/feed';
import { useAssetsStore } from '@/stores/assets';
import NavBar from '@/components/NavBar.vue';
import AccountAlert from '@/components/AccountAlert.vue';

const auth = useAuthStore();
const route = useRoute();

const showNav = computed(() => route.meta.public !== true && !!auth.user);

onMounted(() => auth.fetchMe());

// Retour sur l'app (onglet ou PWA restés ouverts longtemps) : les URL des médias sont
// temporaires (12 h côté serveur). Au-delà de 6 h sans rechargement, on recharge tout ce qui
// affiche des médias (posts, feed publié, avatars, bibliothèque), sinon vidéos noires / cases grises.
const STALE_AFTER_MS = 6 * 3600_000;
const postsStore = usePostsStore();
const feedStore = useFeedStore();
const assetsStore = useAssetsStore();
let lastRefresh = Date.now();
function onVisible(): void {
  if (document.visibilityState !== 'visible' || !auth.user) return;
  if (Date.now() - lastRefresh < STALE_AFTER_MS) return;
  lastRefresh = Date.now();
  const tasks: Promise<unknown>[] = [postsStore.fetchAll(), feedStore.fetchAccounts()];
  if (feedStore.lastAccountId) tasks.push(feedStore.fetchFeed(feedStore.lastPlatform, feedStore.lastAccountId));
  if (assetsStore.loaded) tasks.push(assetsStore.fetchAll(true));
  Promise.allSettled(tasks);
}
onMounted(() => document.addEventListener('visibilitychange', onVisible));
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisible));
</script>

<template>
  <div class="app">
    <NavBar v-if="showNav" />
    <main class="app__main">
      <AccountAlert v-if="showNav && auth.ready" />
      <RouterView v-if="auth.ready || route.meta.public" />
      <div v-else class="app__loading">Chargement…</div>
    </main>
  </div>
</template>

<style scoped>
.app {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}
.app__main {
  flex: 1;
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
  /* Marges latérales/bas qui débordent sous l'encoche et la barre d'accueil
     (viewport-fit=cover) : on garde l'espacement de base, augmenté des zones sûres. */
  padding: 1rem max(1rem, env(safe-area-inset-right)) calc(5rem + env(safe-area-inset-bottom)) max(1rem, env(safe-area-inset-left));
}
.app__loading {
  text-align: center;
  padding: 4rem 0;
  color: var(--muted);
}
</style>
