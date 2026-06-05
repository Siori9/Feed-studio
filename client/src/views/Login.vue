<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { ApiError } from '@/api/client';

const auth = useAuthStore();
const router = useRouter();

const mode = ref<'login' | 'signup'>('login');
const email = ref('');
const password = ref('');
const displayName = ref('');
const error = ref('');
const loading = ref(false);

function toggleMode(): void {
  mode.value = mode.value === 'login' ? 'signup' : 'login';
  error.value = '';
}

async function submit(): Promise<void> {
  error.value = '';
  loading.value = true;
  try {
    if (mode.value === 'signup') {
      await auth.signup(email.value, password.value, displayName.value);
    } else {
      await auth.login(email.value, password.value);
    }
    router.push({ name: 'grid' });
  } catch (e) {
    const fallback = mode.value === 'signup' ? "Erreur lors de l'inscription" : 'Erreur de connexion';
    error.value = e instanceof ApiError ? e.message : fallback;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login">
    <form class="card login__card" @submit.prevent="submit">
      <h1>Feed Studio</h1>
      <p class="muted">
        {{ mode === 'signup' ? 'Crée ton compte pour gérer le feed du groupe.' : 'Connecte-toi pour gérer le feed du groupe.' }}
      </p>
      <div class="stack" style="margin-top: 1.2rem;">
        <div v-if="mode === 'signup'">
          <label>Nom affiché</label>
          <input v-model="displayName" type="text" autocomplete="name" required />
        </div>
        <div>
          <label>Email</label>
          <input v-model="email" type="email" autocomplete="username" required />
        </div>
        <div>
          <label>Mot de passe</label>
          <input
            v-model="password"
            type="password"
            :autocomplete="mode === 'signup' ? 'new-password' : 'current-password'"
            :minlength="mode === 'signup' ? 8 : undefined"
            required
          />
          <p v-if="mode === 'signup'" class="muted login__hint">8 caractères minimum.</p>
        </div>
        <p v-if="error" class="login__error">{{ error }}</p>
        <button class="btn-primary" type="submit" :disabled="loading">
          {{ loading
            ? (mode === 'signup' ? 'Création…' : 'Connexion…')
            : (mode === 'signup' ? 'Créer mon compte' : 'Se connecter') }}
        </button>
        <button class="login__switch" type="button" @click="toggleMode">
          {{ mode === 'signup' ? 'Déjà un compte ? Se connecter' : 'Pas encore de compte ? Créer un compte' }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.login { min-height: 80dvh; display: grid; place-items: center; }
.login__card { width: 100%; max-width: 380px; }
.login__error { color: var(--danger); font-size: 0.9rem; margin: 0; }
.login__hint { font-size: 0.8rem; margin: 0.3rem 0 0; }
.login__switch {
  background: none;
  border: none;
  color: var(--muted);
  font-size: 0.88rem;
  cursor: pointer;
  text-align: center;
  padding: 0.2rem;
  text-decoration: underline;
}
.login__switch:hover { color: var(--text, inherit); }
</style>
