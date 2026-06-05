import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api, getToken, setToken } from '@/api/client';
import type { AuthResponse, User } from '@shared/types';

export const useAuthStore = defineStore('auth', () => {
  const user = ref<User | null>(null);
  const ready = ref(false);

  async function login(email: string, password: string): Promise<void> {
    const res = await api.post<AuthResponse>('/auth/login', { email, password });
    setToken(res.token);
    user.value = res.user;
  }

  async function signup(email: string, password: string, displayName: string): Promise<void> {
    const res = await api.post<AuthResponse>('/auth/signup', { email, password, displayName });
    setToken(res.token);
    user.value = res.user;
  }

  async function fetchMe(): Promise<void> {
    if (!getToken()) {
      ready.value = true;
      return;
    }
    try {
      user.value = await api.get<User>('/auth/me');
    } catch {
      user.value = null;
      setToken(null);
    } finally {
      ready.value = true;
    }
  }

  function logout(): void {
    setToken(null);
    user.value = null;
  }

  return { user, ready, login, signup, fetchMe, logout };
});
