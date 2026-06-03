import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { router } from './router';
import { setUnauthorizedHandler } from './api/client';
import { registerSW } from 'virtual:pwa-register';
import './assets/main.css';

// Enregistre le service worker (notifications push + PWA installable).
registerSW({ immediate: true });

const app = createApp(App);
app.use(createPinia());
app.use(router);

// Redirige vers /login si l'API renvoie 401.
setUnauthorizedHandler(() => {
  if (router.currentRoute.value.name !== 'login') router.push({ name: 'login' });
});

app.mount('#app');
