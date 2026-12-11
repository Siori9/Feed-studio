<script setup lang="ts">
import { onMounted } from 'vue';
import { RouterView, useRoute } from 'vue-router';
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import NavBar from '@/components/NavBar.vue';
import AccountAlert from '@/components/AccountAlert.vue';

const auth = useAuthStore();
const route = useRoute();

const showNav = computed(() => route.meta.public !== true && !!auth.user);

onMounted(() => auth.fetchMe());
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
