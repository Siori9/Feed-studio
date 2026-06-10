<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { CheckCircle2, Clock, Play, Users } from 'lucide-vue-next';
import { usePostsStore } from '@/stores/posts';
import { useFeedStore } from '@/stores/feed';
import type { Post } from '@shared/types';

const postsStore = usePostsStore();
const feed = useFeedStore();
const router = useRouter();

// Date de référence : quand le post a été envoyé, sinon quand il est prévu.
function refDate(p: Post): string | null {
  return p.publishedAt ?? p.scheduledAt;
}
function isSent(p: Post): boolean {
  return p.status === 'published';
}

// Une vidéo ne peut pas s'afficher dans un <img> : on rend un <video> à la place.
function isVideo(p: Post): boolean {
  return p.media[0]?.mediaType === 'video';
}
// Aperçu vidéo : on se cale sur une image du milieu (plutôt que le tout début, souvent noir).
function seekToMiddle(e: Event): void {
  const v = e.target as HTMLVideoElement;
  if (v.duration && isFinite(v.duration)) v.currentTime = v.duration / 2;
}

// page_id de la « connexion » d'un compte (IG et sa Page FB le partagent).
function pageIdOf(accId: string | null): string | null {
  if (!accId) return null;
  const a = feed.accounts.find((x) => x.id === accId);
  return a?.pageId ?? a?.id ?? null;
}

// Comptes regroupés par connexion, pour la barre de filtres.
interface Conn { key: string; label: string }
const connections = computed<Conn[]>(() => {
  const map = new Map<string, Conn>();
  for (const a of feed.accounts) {
    const key = a.pageId ?? a.id;
    let c = map.get(key);
    if (!c) { c = { key, label: '' }; map.set(key, c); }
    if (a.platform === 'instagram') c.label = '@' + (a.username ?? a.externalId);
    else if (!c.label) c.label = a.username ?? a.externalId;
  }
  return [...map.values()];
});
// Filtre : null = tous les comptes ; sinon ensemble de clés (page_id ou 'none').
// Persisté en localStorage pour le retrouver d'une visite à l'autre.
function loadFilter(): Set<string> | null {
  const raw = localStorage.getItem('cal.filter');
  if (!raw || raw === 'all') return null;
  try { return new Set(JSON.parse(raw) as string[]); } catch { return null; }
}
const selected = ref<Set<string> | null>(loadFilter());
function persist(): void {
  localStorage.setItem('cal.filter', selected.value === null ? 'all' : JSON.stringify([...selected.value]));
}
function isSelected(key: string): boolean {
  return selected.value === null || selected.value.has(key);
}
function toggle(key: string): void {
  if (selected.value === null) {
    // Depuis « Tous », un clic isole le compte choisi.
    selected.value = new Set([key]);
  } else {
    const s = new Set(selected.value);
    if (s.has(key)) s.delete(key); else s.add(key);
    // Plus rien de coché → on repasse sur « Tous ».
    selected.value = s.size ? s : null;
  }
  persist();
}
function selectAll(): void {
  selected.value = null;
  persist();
}
const allActive = computed(() => selected.value === null);

function postVisible(p: Post): boolean {
  return isSelected(pageIdOf(p.accountId) ?? 'none');
}

// Posts visibles (filtrés), groupés par jour, du plus récent au plus vieux.
const grouped = computed(() => {
  const map = new Map<string, Post[]>();
  postsStore.posts
    .filter((p) => refDate(p) && postVisible(p))
    .sort((a, b) => (refDate(a)! < refDate(b)! ? 1 : -1)) // décroissant
    .forEach((p) => {
      const day = new Date(refDate(p)!).toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long' });
      if (!map.has(day)) map.set(day, []);
      map.get(day)!.push(p);
    });
  return Array.from(map.entries());
});

function time(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
}

const loadError = ref('');
onMounted(async () => {
  try {
    await Promise.all([postsStore.fetchAll(), feed.fetchAccounts()]);
  } catch (err) {
    loadError.value = `Impossible de charger les publications — ${(err as Error).message}`;
  }
});
</script>

<template>
  <div class="stack">
    <h1>Calendrier</h1>

    <p v-if="loadError" class="cal-error">{{ loadError }}</p>

    <!-- Filtres par compte (multi-sélection) -->
    <div v-if="connections.length > 1" class="filters">
      <Users :size="15" class="filters__icon" />
      <button class="chip" :class="{ 'chip--on': allActive }" @click="selectAll">Tous</button>
      <button
        v-for="c in connections"
        :key="c.key"
        class="chip"
        :class="{ 'chip--on': !allActive && isSelected(c.key) }"
        @click="toggle(c.key)"
      >
        {{ c.label }}
      </button>
    </div>

    <!-- Légende -->
    <div class="legend">
      <span class="legend__item"><span class="dot dot--sent" /> Envoyé</span>
      <span class="legend__item"><span class="dot dot--pending" /> À venir</span>
    </div>

    <p v-if="!grouped.length" class="muted">Aucune publication pour cette sélection.</p>
    <div v-for="[day, posts] in grouped" :key="day" class="card">
      <h2 style="text-transform: capitalize;">{{ day }}</h2>
      <div class="stack" style="gap: 0.5rem;">
        <button
          v-for="p in posts"
          :key="p.id"
          class="cal-item"
          :class="isSent(p) ? 'cal-item--sent' : 'cal-item--pending'"
          @click="router.push({ name: 'post', params: { id: p.id } })"
        >
          <span v-if="p.media[0]?.url && isVideo(p)" class="cal-item__thumb">
            <video
              :src="p.media[0].url"
              muted
              playsinline
              preload="metadata"
              @loadeddata="seekToMiddle"
            />
            <Play :size="14" class="cal-item__play" />
          </span>
          <img v-else-if="p.media[0]?.url" :src="p.media[0].url" alt="" referrerpolicy="no-referrer" />
          <div v-else class="cal-item__noimg" />
          <div class="cal-item__body">
            <strong>{{ time(refDate(p)) }}</strong>
            <span class="muted">{{ p.caption.slice(0, 60) || 'Sans légende' }}</span>
          </div>
          <span class="cal-item__status" :class="isSent(p) ? 'is-sent' : 'is-pending'">
            <CheckCircle2 v-if="isSent(p)" :size="13" />
            <Clock v-else :size="13" />
            {{ isSent(p) ? 'Envoyé' : 'À venir' }}
          </span>
          <span class="cal-item__tags">{{ p.targets.join(' · ') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cal-error { color: var(--danger, #ef4444); background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); border-radius: 8px; padding: 0.5rem 0.7rem; font-size: 0.85rem; }
.filters { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem; }
.filters__icon { color: var(--muted); margin-right: 0.2rem; }
.chip {
  font-size: 0.78rem; padding: 0.3rem 0.7rem; border-radius: 999px;
  background: var(--surface-2); border: 1px solid var(--border, #2a2f3a); color: var(--muted);
}
.chip--on { background: var(--accent-2, #6366f1); border-color: transparent; color: #fff; }

.legend { display: flex; gap: 1rem; font-size: 0.8rem; color: var(--muted); }
.legend__item { display: inline-flex; align-items: center; gap: 0.4rem; }
.dot { width: 10px; height: 10px; border-radius: 999px; display: inline-block; }
.dot--sent { background: #22c55e; }
.dot--pending { background: #fbbf24; }

.cal-item { display: flex; align-items: center; gap: 0.8rem; text-align: left; background: var(--surface-2); padding: 0.5rem; border-left: 3px solid transparent; }
.cal-item--sent { border-left-color: #22c55e; }
.cal-item--pending { border-left-color: #fbbf24; }
.cal-item--sent img, .cal-item--sent .cal-item__thumb, .cal-item--sent .cal-item__noimg { opacity: 0.85; }
.cal-item img, .cal-item__thumb, .cal-item__noimg { width: 48px; height: 48px; border-radius: 8px; object-fit: cover; background: var(--border); flex-shrink: 0; }
.cal-item__thumb { position: relative; display: block; overflow: hidden; }
.cal-item__thumb video { width: 100%; height: 100%; object-fit: cover; display: block; }
.cal-item__play { position: absolute; inset: 0; margin: auto; color: #fff; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6)); }
.cal-item__body { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.cal-item__body span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cal-item__status { display: inline-flex; align-items: center; gap: 0.3rem; font-size: 0.72rem; font-weight: 600; padding: 0.15rem 0.5rem; border-radius: 999px; white-space: nowrap; }
.cal-item__status.is-sent { color: #86efac; background: rgba(34, 197, 94, 0.16); }
.cal-item__status.is-pending { color: #fcd34d; background: rgba(251, 191, 36, 0.16); }
.cal-item__tags { font-size: 0.75rem; color: var(--muted); text-transform: capitalize; }
</style>
