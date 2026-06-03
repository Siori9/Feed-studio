<script setup lang="ts">
import { onMounted } from 'vue';
import { RouterView, useRoute } from 'vue-router';
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import NavBar from '@/components/NavBar.vue';

const auth = useAuthStore();
const route = useRoute();

const showNav = computed(() => route.meta.public !== true && !!auth.user);

onMounted(() => auth.fetchMe());
</script>

<template>
  <div class="app">
    <NavBar v-if="showNav" />
    <main class="app__main">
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
  padding: 1rem 1rem 5rem;
}
.app__loading {
  text-align: center;
  padding: 4rem 0;
  color: var(--muted);
}
</style>
