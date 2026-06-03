import { createRouter, createWebHistory } from 'vue-router';
import { getToken } from '@/api/client';

export const router = createRouter({
  history: createWebHistory(),
  // Remonter en haut à chaque navigation (sinon le scroll de l'éditeur est
  // conservé en arrivant sur la grille). On respecte la position mémorisée
  // (boutons précédent/suivant) et les ancres.
  scrollBehavior(_to, _from, savedPosition) {
    if (savedPosition) return savedPosition;
    return { top: 0 };
  },
  routes: [
    { path: '/login', name: 'login', component: () => import('@/views/Login.vue'), meta: { public: true } },
    { path: '/', name: 'grid', component: () => import('@/views/Grid.vue') },
    { path: '/post/:id?', name: 'post', component: () => import('@/views/PostEditor.vue') },
    { path: '/calendar', name: 'calendar', component: () => import('@/views/Calendar.vue') },
    { path: '/settings', name: 'settings', component: () => import('@/views/Settings.vue') },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !getToken()) return { name: 'login' };
  if (to.name === 'login' && getToken()) return { name: 'grid' };
  return true;
});
