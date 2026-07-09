<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router';
import { Grid3x3, CalendarDays, Settings, Plus, LogOut } from 'lucide-vue-next';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();

function logout(): void {
  auth.logout();
  router.push({ name: 'login' });
}
</script>

<template>
  <nav class="nav">
    <div class="nav__brand">Feed Studio</div>
    <div class="spacer" />
    <RouterLink :to="{ name: 'grid' }" class="nav__link" title="Grille"><Grid3x3 :size="20" /></RouterLink>
    <RouterLink :to="{ name: 'calendar' }" class="nav__link" title="Calendrier"><CalendarDays :size="20" /></RouterLink>
    <RouterLink :to="{ name: 'post' }" class="nav__link nav__link--accent" title="Nouvelle publication"><Plus :size="20" /></RouterLink>
    <RouterLink :to="{ name: 'settings' }" class="nav__link" title="Réglages"><Settings :size="20" /></RouterLink>
    <button class="nav__logout" title="Déconnexion" @click="logout"><LogOut :size="18" /></button>
  </nav>
</template>

<style scoped>
.nav {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  /* La barre collée en haut passe sous l'encoche (viewport-fit=cover) : on décale
     son contenu des zones sûres pour qu'il reste visible et tactile sur mobile. */
  padding: calc(0.7rem + env(safe-area-inset-top)) max(1rem, env(safe-area-inset-right)) 0.7rem max(1rem, env(safe-area-inset-left));
  background: rgba(15, 15, 16, 0.85);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border);
}
.nav__brand { font-weight: 700; letter-spacing: -0.02em; }
.nav__link {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  color: var(--muted);
}
.nav__link:hover, .router-link-active.nav__link { color: var(--text); background: var(--surface-2); }
.nav__link--accent {
  background: linear-gradient(95deg, var(--accent-2), var(--accent));
  color: #fff;
}
.nav__logout { background: transparent; padding: 0.5rem; color: var(--muted); }
</style>
