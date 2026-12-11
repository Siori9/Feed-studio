<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import draggable from 'vuedraggable';
import {
  RefreshCw, Plus, Clock,
  ChevronDown, Menu, AtSign, Home, Search, Send, Clapperboard,
  ThumbsUp, MessageCircle, Share2, MoreHorizontal, Globe, Users, Bell, PlaySquare, Pin, PinOff,
} from 'lucide-vue-next';
import { usePostsStore } from '@/stores/posts';
import { useFeedStore } from '@/stores/feed';
import FramedVideo from '@/components/FramedVideo.vue';
import { MAX_PINNED_POSTS, type Platform, type Post, type PublishedItem, type SocialAccount } from '@shared/types';

const postsStore = usePostsStore();
const feedStore = useFeedStore();
const router = useRouter();
const route = useRoute();

const platform = ref<Platform>(feedStore.lastPlatform);
const selectedAccountId = ref<string>(feedStore.lastAccountId);
const refreshing = ref(false);
const loadError = ref('');
const clock = ref('');

// Comptes disponibles pour la plateforme courante (connectés + suivis par @).
const platformAccounts = computed<SocialAccount[]>(() =>
  feedStore.accounts.filter((a) => a.platform === platform.value),
);

// page_id de la « connexion » d'un compte (IG et sa Page FB le partagent).
function pageIdOf(accId: string | null | undefined): string | null {
  if (!accId) return null;
  const a = feedStore.accounts.find((x) => x.id === accId);
  return a?.pageId ?? a?.id ?? null;
}
const currentPageId = computed(() => pageIdOf(selectedAccountId.value || platformAccounts.value[0]?.id));

// Posts planifiés/draft : plateforme courante + compte courant (ou non assignés).
// Un brouillon sans compte (account_id null) reste visible partout (héritage).
const planned = computed<Post[]>(() =>
  postsStore.posts
    .filter((p) => p.status !== 'published' && p.targets.includes(platform.value))
    .filter((p) => !p.accountId || pageIdOf(p.accountId) === currentPageId.value)
    .sort((a, b) => a.position - b.position),
);

const publishedItems = computed(() => feedStore.published);

// Tuiles de la grille : un post simple, ou un groupe « puzzle » (visuel réparti sur N posts).
type Tile =
  | { key: string; kind: 'single'; post: Post }
  | { key: string; kind: 'group'; groupId: string; posts: Post[]; rows: number; cols: number };

// Regroupe les tranches contiguës (même group_id) en une seule tuile, dans l'ordre row-major.
function buildTiles(posts: Post[]): Tile[] {
  const out: Tile[] = [];
  const groups = new Map<string, Extract<Tile, { kind: 'group' }>>();
  for (const p of posts) {
    if (p.groupId) {
      let g = groups.get(p.groupId);
      if (!g) {
        g = { key: `g-${p.groupId}`, kind: 'group', groupId: p.groupId, posts: [], rows: p.groupRows ?? 1, cols: p.groupCols ?? 1 };
        groups.set(p.groupId, g);
        out.push(g);
      }
      g.posts.push(p);
    } else {
      out.push({ key: `p-${p.id}`, kind: 'single', post: p });
    }
  }
  for (const g of groups.values()) g.posts.sort((a, b) => (a.groupIndex ?? 0) - (b.groupIndex ?? 0));
  return out;
}

// Étale une liste de tuiles en ids de posts (groupes développés en ordre row-major).
function tilesToIds(tiles: Tile[]): string[] {
  return tiles.flatMap((t) => (t.kind === 'group' ? t.posts.map((p) => p.id) : [t.post.id]));
}

// Grille continue, dans l'ordre du vrai profil Instagram : publications épinglées (figées, le
// dernier épinglé en tête), puis brouillons (À venir, draggables), puis publiés (figés), du plus
// récent au plus ancien. Un nouveau post s'insère sous les épinglés, comme sur Instagram.
type GridCell = Tile | { key: string; kind: 'published'; pub: PublishedItem };

// L'épinglage n'existe que sur la grille Instagram (Facebook n'en tient pas compte ici).
const pinnedItems = computed(() =>
  platform.value !== 'instagram'
    ? []
    : publishedItems.value
        .filter((i) => i.pinnedAt)
        .sort((a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '')),
);
const unpinnedItems = computed(() =>
  platform.value !== 'instagram'
    ? publishedItems.value
    : publishedItems.value
        .filter((i) => !i.pinnedAt)
        .sort((a, b) => b.postedAt.localeCompare(a.postedAt)),
);
const toPublishedCell = (i: PublishedItem): GridCell => ({ key: i.id, kind: 'published', pub: i });

const gridItems = ref<GridCell[]>([]);
watch(
  [planned, pinnedItems, unpinnedItems],
  () => {
    gridItems.value = [
      ...pinnedItems.value.map(toPublishedCell),
      ...buildTiles(planned.value),
      ...unpinnedItems.value.map(toPublishedCell),
    ];
  },
  { immediate: true },
);

// Épingler / désépingler une publication (max 3, comme Instagram).
const pinBusy = ref<string | null>(null);
async function togglePin(item: PublishedItem): Promise<void> {
  if (pinBusy.value) return;
  const pin = !item.pinnedAt;
  if (pin && pinnedItems.value.length >= MAX_PINNED_POSTS) {
    loadError.value = `Instagram n'autorise que ${MAX_PINNED_POSTS} publications épinglées : désépingles-en une d'abord.`;
    return;
  }
  pinBusy.value = item.id;
  loadError.value = '';
  try {
    await feedStore.setPinned(item.id, pin);
  } catch (err) {
    loadError.value = (err as Error).message;
  } finally {
    pinBusy.value = null;
  }
}

// Empêche de déplacer un post publié, ou d'insérer un brouillon dans la zone publiée.
function onMove(evt: { draggedContext: { element: GridCell }; relatedContext: { element: GridCell | null } }): boolean {
  if (evt.draggedContext.element.kind === 'published') return false;
  return !evt.relatedContext.element || evt.relatedContext.element.kind !== 'published';
}

const currentAccount = computed<SocialAccount | undefined>(
  () => platformAccounts.value.find((a) => a.id === selectedAccountId.value) ?? platformAccounts.value[0],
);
const currentUsername = computed(
  () => currentAccount.value?.username ?? currentAccount.value?.externalId ?? 'mon_compte',
);
const avatarUrl = computed(() => currentAccount.value?.profilePicUrl || null);

// Avatar de Page : photo du compte courant, sinon celle du compte Instagram
// de la MÊME connexion (même page_id) — pas le premier compte IG global.
const linkedIg = computed(() =>
  feedStore.accounts.find((a) => a.platform === 'instagram' && (a.pageId ?? a.id) === currentPageId.value),
);
const pageAvatar = computed(() => currentAccount.value?.profilePicUrl || linkedIg.value?.profilePicUrl || null);

// Cartes du feed Facebook : posts planifiés (à venir) puis publiés, normalisés.
interface FbCard {
  id: string;
  img: string | null;
  /** URL vidéo si la publication est une vidéo (sinon null) ; `img` sert alors de poster. */
  video: string | null;
  /** Post planifié (brouillon) : permet l'aperçu fidèle d'une vidéo via FramedVideo. null si publié. */
  post: Post | null;
  caption: string;
  date: string | null;
  upcoming: boolean;
  link: string | null;
  postId: string | null;
}
const fbCards = ref<FbCard[]>([]);
watch(
  [planned, publishedItems],
  () => {
    fbCards.value = [
      ...planned.value.map((p) => ({
        id: `p-${p.id}`, img: thumb(p), video: null, post: p, caption: p.caption, date: p.scheduledAt, upcoming: true, link: null, postId: p.id,
      })),
      ...publishedItems.value.map((i) => ({
        id: i.id,
        img: i.thumbnailUrl ?? (isVideoPub(i) ? null : i.mediaUrl),
        video: isVideoPub(i) ? i.mediaUrl : null,
        post: null,
        caption: i.caption ?? '', date: i.postedAt, upcoming: false, link: i.permalink, postId: null,
      })),
    ];
  },
  { immediate: true },
);

// Drag des brouillons Facebook (publiés figés), même persistance que la grille Instagram.
function onMoveFb(evt: { draggedContext: { element: FbCard }; relatedContext: { element: FbCard | null } }): boolean {
  if (!evt.draggedContext.element.upcoming) return false;
  return !evt.relatedContext.element || evt.relatedContext.element.upcoming;
}
async function onReorderFb(): Promise<void> {
  const ids = fbCards.value.filter((c) => c.upcoming && c.postId).map((c) => c.postId as string);
  await postsStore.reorder(ids);
}

function fbDate(iso: string | null): string {
  if (!iso) return 'Brouillon';
  return new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function openCard(c: FbCard): void {
  if (c.postId) router.push({ name: 'post', params: { id: c.postId } });
  else if (c.link) window.open(c.link, '_blank');
}

function thumb(post: Post): string | null {
  return post.media[0]?.url ?? null;
}
// Média à jouer en direct (vignette fidèle à l'aperçu) : base vidéo, ou image avec vidéo posée.
function hasLiveVideo(post: Post): boolean {
  const m = post.media[0];
  return m?.mediaType === 'video' || !!m?.editRecipe?.overlays?.some((o) => o.mediaType === 'video');
}

/** Une publication déjà postée est-elle une vidéo (IG renvoie 'VIDEO', FB 'video'/reels) ? */
function isVideoPub(p: PublishedItem): boolean {
  return /video|reel/i.test(p.mediaType);
}

// Post « représentatif » d'une tuile (1ʳᵉ tranche d'un groupe) — pour ouvrir l'éditeur / la vignette.
function tilePost(t: Tile): Post {
  return t.kind === 'group' ? t.posts[0] : t.post;
}

function dateLabel(iso: string | null): string {
  if (!iso) return 'brouillon';
  return new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

async function onReorder(): Promise<void> {
  const planTiles = gridItems.value.filter((c): c is Tile => c.kind === 'single' || c.kind === 'group');
  try {
    await postsStore.reorder(tilesToIds(planTiles));
  } catch (err) {
    loadError.value = `Réordonnancement non enregistré — ${(err as Error).message}`;
  }
}

// Bande compacte de réorganisation des brouillons (vignettes) — pratique quand les cartes sont hautes.
const draftStrip = ref<Tile[]>([]);
watch(planned, (v) => { draftStrip.value = buildTiles(v); }, { immediate: true });
async function onReorderStrip(): Promise<void> {
  try {
    await postsStore.reorder(tilesToIds(draftStrip.value));
  } catch (err) {
    loadError.value = `Réordonnancement non enregistré — ${(err as Error).message}`;
  }
}

async function loadFeed(refresh = false): Promise<void> {
  refreshing.value = refresh;
  loadError.value = '';
  try {
    // On rafraîchit le feed réel ET les brouillons/planifiés : une publication
    // programmée peut être passée « published » entre-temps (elle doit disparaître des cartes).
    await Promise.all([
      feedStore.fetchFeed(platform.value, selectedAccountId.value || undefined, refresh),
      refresh ? postsStore.fetchAll() : Promise.resolve(),
    ]);
  } catch (err) {
    loadError.value = `Impossible de charger le feed — ${(err as Error).message}`;
  } finally {
    refreshing.value = false;
  }
}

async function switchPlatform(p: Platform): Promise<void> {
  const pageId = currentPageId.value; // connexion actuellement sélectionnée
  platform.value = p;
  // On garde le même compte (même page_id) sur la nouvelle plateforme si possible.
  const sameConn = platformAccounts.value.find((a) => (a.pageId ?? a.id) === pageId);
  selectedAccountId.value = sameConn?.id ?? platformAccounts.value[0]?.id ?? '';
  feedStore.setSelection(platform.value, selectedAccountId.value);
  await loadFeed();
}

async function onAccountChange(): Promise<void> {
  feedStore.setSelection(platform.value, selectedAccountId.value);
  await loadFeed();
}

// Verrou de scroll de page : la grille tient dans l'écran (scroll interne au besoin).
// Désactivé sous 760px (layout empilé qui nécessite le scroll).
function setScrollLock(): void {
  const lock = window.innerWidth > 760;
  document.documentElement.style.overflow = lock ? 'hidden' : '';
  document.body.style.overflow = lock ? 'hidden' : '';
}
onBeforeUnmount(() => {
  window.removeEventListener('resize', setScrollLock);
  document.documentElement.style.overflow = '';
  document.body.style.overflow = '';
});

onMounted(async () => {
  setScrollLock();
  window.addEventListener('resize', setScrollLock);
  clock.value = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  try {
    await Promise.all([postsStore.fetchAll(), feedStore.fetchAccounts()]);
  } catch (err) {
    loadError.value = `Impossible de charger les comptes — ${(err as Error).message}`;
  }
  // Restaure le compte + la plateforme transmis par l'éditeur (sinon défauts).
  const qPlatform = route.query.platform as Platform | undefined;
  const qAccount = route.query.account as string | undefined;
  if (qPlatform === 'instagram' || qPlatform === 'facebook') platform.value = qPlatform;
  // Compte : paramètre d'URL (retour éditeur) > dernier compte mémorisé > premier disponible.
  const validHere = (id?: string) => !!id && platformAccounts.value.some((a) => a.id === id);
  selectedAccountId.value = validHere(qAccount) ? qAccount!
    : validHere(feedStore.lastAccountId) ? feedStore.lastAccountId
    : platformAccounts.value[0]?.id ?? '';
  feedStore.setSelection(platform.value, selectedAccountId.value);
  // Après une publication, on force une actualisation du feed réel.
  await loadFeed(route.query.refresh === '1');
});
</script>

<template>
  <div class="grid-view">
    <!-- Colonne gauche : contrôles -->
    <div class="gv-controls">
    <p v-if="loadError" class="gv-error">{{ loadError }}</p>
    <div class="row" style="margin-bottom: 2.5rem; flex-wrap: wrap;">
      <div class="toggle">
        <button :class="{ active: platform === 'instagram' }" @click="switchPlatform('instagram')">Instagram</button>
        <button :class="{ active: platform === 'facebook' }" @click="switchPlatform('facebook')">Facebook</button>
      </div>
      <select
        v-if="platformAccounts.length"
        v-model="selectedAccountId"
        class="acct-select"
        @change="onAccountChange"
      >
        <option v-for="a in platformAccounts" :key="a.id" :value="a.id">
          @{{ a.username ?? a.externalId }}
        </option>
      </select>
    </div>
    <div class="row" style="margin-bottom: 1rem; flex-wrap: wrap;">
      <button class="btn-ghost" :disabled="refreshing" @click="loadFeed(true)">
        <RefreshCw :size="16" :class="{ spin: refreshing }" /> Actualiser
      </button>
      <button class="btn-primary" @click="router.push({ name: 'post', query: { account: currentAccount?.id, platform } })"><Plus :size="16" /> Créer</button>
    </div>

    <p class="muted hint">
      Glisse-dépose les publications <strong>à venir</strong> pour composer ton feed. Les posts déjà
      publiés (plus bas) sont figés.
    </p>

    <!-- Bande compacte pour réordonner les brouillons sans scroller dans le téléphone -->
    <div v-if="draftStrip.length >= 1" class="reorder">
      <h3 class="reorder__title">Réorganiser les brouillons</h3>
      <p class="reorder__hint">Glisse les vignettes (le plus récent à gauche). L'aperçu se met à jour en direct.</p>
      <draggable
        :list="draftStrip"
        item-key="id"
        class="reorder__strip"
        :animation="180"
        @end="onReorderStrip"
      >
        <template #item="{ element, index }">
          <div
            class="reorder__thumb"
            :title="tilePost(element).caption || 'brouillon'"
            @click="router.push({ name: 'post', params: { id: tilePost(element).id } })"
          >
            <template v-if="thumb(tilePost(element))">
              <FramedVideo
                v-if="hasLiveVideo(tilePost(element))"
                :src="thumb(tilePost(element))!"
                :base-type="tilePost(element).media[0].mediaType"
                :recipe="tilePost(element).media[0].editRecipe ?? null"
                :ratio="3 / 4"
                :controls="false"
                :autoplay="false"
              />
              <img v-else :src="thumb(tilePost(element))!" alt="" />
            </template>
            <span v-else class="reorder__empty">∅</span>
            <span v-if="element.kind === 'group'" class="reorder__frame">{{ element.rows }}×{{ element.cols }}</span>
            <span class="reorder__num">{{ index + 1 }}</span>
          </div>
        </template>
      </draggable>
    </div>
    </div>

    <!-- Colonne droite : aperçu façon profil Instagram -->
    <div class="gv-phone">
    <div class="phone">
      <div class="phone__screen" :class="platform === 'facebook' ? 'is-fb' : 'is-ig'">
        <!-- Barre d'état (commune) -->
        <div class="ig-status">
          <span>{{ clock }}</span>
          <span class="ig-status__batt"><i /></span>
        </div>

        <!-- ===================== Instagram ===================== -->
        <template v-if="platform === 'instagram'">
        <!-- Barre du haut -->
        <div class="ig-topbar">
          <Plus :size="24" />
          <span class="ig-topbar__title">{{ currentUsername }} <ChevronDown :size="16" /></span>
          <span class="ig-topbar__right"><AtSign :size="22" /><Menu :size="24" /></span>
        </div>

        <!-- Feed scrollable (barres du haut/bas figées) — grille continue brouillons + publiés -->
        <div class="ig-feed">
          <draggable
            v-if="gridItems.length"
            :list="gridItems"
            item-key="key"
            class="grid"
            :animation="180"
            filter=".cell--published"
            :prevent-on-filter="false"
            :move="onMove"
            @end="onReorder"
          >
            <template #item="{ element }">
              <div
                v-if="element.kind === 'group'"
                class="cell cell--group"
                :style="{ gridColumn: `span ${element.cols}`, gridRow: `span ${element.rows}`, aspectRatio: `${3 * element.cols} / ${4 * element.rows}` }"
                @click="router.push({ name: 'post', params: { id: element.posts[0].id } })"
              >
                <span class="cell__slices" :style="{ gridTemplateColumns: `repeat(${element.cols}, 1fr)`, gridTemplateRows: `repeat(${element.rows}, 1fr)` }">
                  <img v-for="p in element.posts" :key="p.id" :src="thumb(p) ?? ''" alt="" />
                </span>
                <span class="cell__badge"><Clock :size="11" /> {{ dateLabel(element.posts[0].scheduledAt) }} · {{ element.rows }}×{{ element.cols }}</span>
              </div>
              <div
                v-else-if="element.kind === 'single'"
                class="cell cell--planned"
                @click="router.push({ name: 'post', params: { id: element.post.id } })"
              >
                <template v-if="thumb(element.post)">
                  <FramedVideo
                    v-if="hasLiveVideo(element.post)"
                    :src="thumb(element.post)!"
                    :base-type="element.post.media[0].mediaType"
                    :recipe="element.post.media[0].editRecipe ?? null"
                    :ratio="3 / 4"
                    :controls="false"
                    :autoplay="false"
                  />
                  <img v-else :src="thumb(element.post)!" alt="" />
                </template>
                <div v-else class="cell__empty">sans visuel</div>
                <span class="cell__badge"><Clock :size="11" /> {{ dateLabel(element.post.scheduledAt) }}</span>
                <span v-if="element.post.media.length > 1" class="cell__count">+{{ element.post.media.length - 1 }}</span>
              </div>
              <a
                v-else
                class="cell cell--published"
                :href="element.pub.permalink ?? '#'"
                target="_blank"
              >
                <video
                  v-if="isVideoPub(element.pub)"
                  :src="element.pub.mediaUrl"
                  :poster="element.pub.thumbnailUrl ?? undefined"
                  muted autoplay loop playsinline preload="metadata"
                />
                <img v-else :src="element.pub.thumbnailUrl ?? element.pub.mediaUrl" alt="" referrerpolicy="no-referrer" />
                <button
                  v-if="platform === 'instagram'"
                  type="button"
                  class="cell__pin"
                  :class="{ 'cell__pin--on': element.pub.pinnedAt }"
                  :disabled="pinBusy === element.pub.id"
                  :title="element.pub.pinnedAt ? 'Désépingler' : 'Épingler en haut du profil'"
                  :aria-label="element.pub.pinnedAt ? 'Désépingler' : 'Épingler en haut du profil'"
                  @click.prevent.stop="togglePin(element.pub)"
                >
                  <PinOff v-if="element.pub.pinnedAt" class="cell__pin-off" :size="14" />
                  <Pin :class="{ 'cell__pin-on': element.pub.pinnedAt }" :size="14" />
                </button>
              </a>
            </template>
          </draggable>
          <p v-else class="muted empty">
            Aucun post récupéré. Connecte ton compte dans les
            <RouterLink :to="{ name: 'settings' }" style="text-decoration: underline;">réglages</RouterLink>,
            puis clique sur « Actualiser ».
          </p>
        </div>

        <!-- Barre de navigation -->
        <div class="ig-nav">
          <Home :size="24" />
          <Clapperboard :size="24" />
          <Send :size="24" />
          <Search :size="24" />
          <span class="ig-nav__me">
            <img v-if="avatarUrl" :src="avatarUrl" alt="" referrerpolicy="no-referrer" />
          </span>
        </div>
        </template>

        <!-- ===================== Facebook ===================== -->
        <template v-else>
          <!-- Barre du haut -->
          <div class="fb-topbar">
            <span class="fb-topbar__brand">facebook</span>
            <span class="fb-topbar__icons">
              <span><Search :size="18" /></span>
              <span><MessageCircle :size="18" /></span>
            </span>
          </div>

          <!-- Feed vertical de cartes (brouillons draggables, publiés figés) -->
          <div class="fb-feed">
            <draggable
              v-if="fbCards.length"
              :list="fbCards"
              item-key="id"
              :animation="180"
              filter=".fb-card--published"
              :prevent-on-filter="false"
              :move="onMoveFb"
              @end="onReorderFb"
            >
              <template #item="{ element: c }">
                <article
                  class="fb-card"
                  :class="c.upcoming ? 'fb-card--draft' : 'fb-card--published'"
                  @click="openCard(c)"
                >
                  <div class="fb-card__head">
                    <span class="fb-card__avatar">
                      <img v-if="pageAvatar" :src="pageAvatar" alt="" referrerpolicy="no-referrer" />
                    </span>
                    <div class="fb-card__meta">
                      <span class="fb-card__name">{{ currentUsername }}</span>
                      <span class="fb-card__sub">
                        <span v-if="c.upcoming" class="fb-card__badge">À venir</span>
                        {{ fbDate(c.date) }} · <Globe :size="11" />
                      </span>
                    </div>
                    <MoreHorizontal :size="20" class="fb-card__more" />
                  </div>
                  <p v-if="c.caption" class="fb-card__text">{{ c.caption }}</p>
                  <FramedVideo
                    v-if="c.post && hasLiveVideo(c.post)"
                    :src="thumb(c.post)!"
                    :base-type="c.post.media[0].mediaType"
                    :recipe="c.post.media[0].editRecipe ?? null"
                    :ratio="c.post.media[0].editRecipe?.ratio ?? 3 / 4"
                    :controls="false"
                    :autoplay="false"
                    class="fb-card__img"
                  />
                  <video
                    v-else-if="c.video"
                    :src="c.video"
                    :poster="c.img ?? undefined"
                    class="fb-card__img"
                    muted autoplay loop playsinline preload="metadata"
                  />
                  <img v-else-if="c.img" :src="c.img" class="fb-card__img" alt="" referrerpolicy="no-referrer" />
                  <div class="fb-card__actions">
                    <span><ThumbsUp :size="16" /> J'aime</span>
                    <span><MessageCircle :size="16" /> Commenter</span>
                    <span><Share2 :size="16" /> Partager</span>
                  </div>
                </article>
              </template>
            </draggable>
            <p v-else class="muted empty">
              Aucune publication. Connecte ta Page dans les
              <RouterLink :to="{ name: 'settings' }" style="text-decoration: underline;">réglages</RouterLink>,
              puis clique sur « Actualiser ».
            </p>
          </div>

          <!-- Barre de navigation -->
          <div class="fb-nav">
            <Home :size="22" />
            <Users :size="22" />
            <PlaySquare :size="22" />
            <Bell :size="22" />
            <Menu :size="22" />
          </div>
        </template>
      </div>
    </div>
    </div>
  </div>
</template>

<style scoped>
.toggle { display: inline-flex; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
.toggle button { background: transparent; border-radius: 0; padding: 0.5rem 1rem; color: var(--muted); }
.toggle button.active { background: var(--surface-2); color: var(--text); }
.acct-select { width: auto; padding: 0.5rem 0.7rem; }
.hint { margin: 0 0 1.2rem; }

/* Deux colonnes : contrôles à gauche, téléphone fixe à droite.
   La vue tient dans l'écran (pas de scroll de page) ; la colonne de gauche
   scrolle en interne si la bande de réorganisation déborde. */
.grid-view { display: flex; gap: 2rem; align-items: flex-start; height: calc(100dvh - 5rem); overflow: hidden; }
.gv-controls { flex: 1; min-width: 0; max-height: 100%; overflow-y: auto; overflow-anchor: none; scrollbar-width: none; }
.gv-controls::-webkit-scrollbar { display: none; }
.gv-error { color: var(--danger, #ef4444); background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); border-radius: 8px; padding: 0.5rem 0.7rem; margin-bottom: 1rem; font-size: 0.85rem; }
.gv-phone { flex: none; }
@media (max-width: 760px) {
  .grid-view { flex-direction: column; height: auto; overflow: visible; }
  .gv-controls { max-height: none; overflow: visible; }
  .gv-phone { align-self: center; }
}

/* Bande compacte de réorganisation des brouillons */
.reorder { margin-top: 0.4rem; }
.reorder__title { font-size: 0.98rem; margin: 0 0 0.15rem; }
.reorder__hint { font-size: 0.8rem; color: var(--muted); margin: 0 0 0.7rem; }
.reorder__strip { display: flex; flex-wrap: wrap; gap: 6px; }
.reorder__thumb {
  position: relative;
  width: 60px;
  aspect-ratio: 3 / 4;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface-2);
  border: 1px solid var(--border);
  cursor: grab;
}
.reorder__thumb:active { cursor: grabbing; }
.reorder__thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.reorder__thumb .fv { height: 100%; }
.reorder__empty { display: grid; place-items: center; height: 100%; color: var(--muted); }
.reorder__num {
  position: absolute;
  top: 3px;
  left: 3px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 0.62rem;
  padding: 0 5px;
  border-radius: 6px;
}

/* Cadre façon téléphone */
.phone {
  width: 310px;
  max-width: 100%;
  margin: 0.5rem auto 0;
  background: #050506;
  border-radius: 37px;
  padding: 9px;
  box-shadow: 0 0 0 2px #2a2a30, 0 18px 50px rgba(0, 0, 0, 0.55);
}
.phone__screen {
  position: relative;
  height: 560px; /* hauteur fixe → ratio ~1.9, proportions d'un vrai smartphone */
  display: flex;
  flex-direction: column;
  background: #0d1017; /* fond réel du thème sombre Instagram (échantillonné), pas un noir pur */
  color: #f4f4f5;
  border-radius: 28px;
  overflow: hidden;
}

/* Feed scrollable entre les barres figées */
.ig-feed {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-anchor: none;
  scrollbar-width: none;
}
.ig-feed::-webkit-scrollbar { display: none; }
.ig-status, .ig-topbar, .ig-nav { flex: none; }

/* Barre d'état */
.ig-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 18px 3px;
  font-size: 0.72rem;
  font-weight: 600;
}
.ig-status__batt {
  position: relative;
  width: 21px;
  height: 11px;
  border: 1.5px solid var(--muted);
  border-radius: 3px;
}
.ig-status__batt::after {
  content: '';
  position: absolute;
  right: -3px;
  top: 3px;
  width: 2px;
  height: 4px;
  background: var(--muted);
  border-radius: 0 2px 2px 0;
}
.ig-status__batt i {
  position: absolute;
  inset: 1.5px;
  width: 65%;
  background: #f4f4f5;
  border-radius: 1px;
}

/* Barre du haut */
.ig-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px 12px;
}
.ig-topbar__title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 700;
  font-size: 1.02rem;
}
.ig-topbar__right { display: inline-flex; align-items: center; gap: 14px; }

/* Barre de navigation */
.ig-nav {
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 11px 14px 13px;
  border-top: 1px solid var(--border);
  margin-top: 3px;
}
.ig-nav__me {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  overflow: hidden;
  background: linear-gradient(95deg, var(--accent-2), var(--accent));
  box-shadow: 0 0 0 1.5px var(--text);
}
.ig-nav__me img { width: 100%; height: 100%; object-fit: cover; display: block; }

.sec { font-size: 0.72rem; color: var(--muted); margin: 0.5rem 0.7rem 0.4rem; }
.empty { padding: 1rem 0.9rem; margin: 0; }

/* ===== Thème Facebook ===== */
.phone__screen.is-fb { background: #18191a; color: #e4e6eb; }

.fb-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 14px 10px;
  flex: none;
}
.fb-topbar__brand { font-size: 1.45rem; font-weight: 800; color: #1877f2; letter-spacing: -0.6px; }
.fb-topbar__icons { display: inline-flex; gap: 8px; }
.fb-topbar__icons span {
  width: 33px;
  height: 33px;
  border-radius: 999px;
  background: #3a3b3c;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #e4e6eb;
}

.fb-feed { flex: 1; min-height: 0; overflow-y: auto; overflow-anchor: none; scrollbar-width: none; background: #18191a; }
.fb-feed::-webkit-scrollbar { display: none; }

.fb-card { background: #242526; margin-bottom: 8px; cursor: pointer; }
.fb-card--draft { cursor: grab; }
.fb-card--draft:active { cursor: grabbing; }
.fb-card__head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 8px; }
.fb-card__avatar {
  width: 38px;
  height: 38px;
  border-radius: 999px;
  overflow: hidden;
  flex: none;
  background: linear-gradient(95deg, #1877f2, #0a4bb3);
}
.fb-card__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.fb-card__meta { display: flex; flex-direction: column; flex: 1; min-width: 0; }
.fb-card__name { font-weight: 600; font-size: 0.86rem; color: #e4e6eb; }
.fb-card__sub { display: inline-flex; align-items: center; gap: 4px; font-size: 0.72rem; color: #b0b3b8; }
.fb-card__badge { background: #1877f2; color: #fff; font-size: 0.64rem; padding: 1px 6px; border-radius: 6px; font-weight: 600; }
.fb-card__more { color: #b0b3b8; flex: none; }
.fb-card__text { margin: 0; padding: 0 12px 8px; font-size: 0.82rem; line-height: 1.35; color: #e4e6eb; white-space: pre-wrap; }
.fb-card__img { width: 100%; display: block; }
.fb-card__img:is(video) { object-fit: cover; }
.fb-card__actions { display: flex; border-top: 1px solid #3a3b3c; }
.fb-card__actions span {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 0;
  font-size: 0.78rem;
  font-weight: 600;
  color: #b0b3b8;
}

.fb-nav {
  display: flex;
  align-items: center;
  justify-content: space-around;
  padding: 9px 14px 11px;
  border-top: 1px solid #3a3b3c;
  color: #b0b3b8;
  flex: none;
}

/* Grille calée sur le feed Instagram : 3 colonnes, ratio portrait 3:4, gouttières hairline, coins droits.
   Le 3:4 = ratio natif des posts Instagram → aucune coupe, et les feeds « puzzle » (visuel réparti sur
   plusieurs posts) se réassemblent au pixel, exactement comme dans la grille du profil. */
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  grid-auto-flow: row dense;
  gap: 1.5px;
}
.cell {
  position: relative;
  aspect-ratio: 3 / 4;
  background: var(--surface);
  overflow: hidden;
  border-radius: 0;
}
.cell img, .cell video { width: 100%; height: 100%; object-fit: cover; display: block; }
.cell .fv { width: 100%; height: 100%; }
.cell--planned { cursor: grab; }
.cell--planned:active { cursor: grabbing; }

/* Bloc puzzle : tranches réassemblées sur cols×rows cases */
.cell--group { cursor: grab; }
.cell--group:active { cursor: grabbing; }
.cell__slices { display: grid; gap: 1.5px; width: 100%; height: 100%; }
.cell__slices img { width: 100%; height: 100%; object-fit: cover; display: block; }
.reorder__frame {
  position: absolute; top: 3px; right: 3px;
  background: var(--accent-2); color: #fff;
  font-size: 0.56rem; padding: 0 4px; border-radius: 5px;
}
.cell__empty { display: grid; place-items: center; height: 100%; font-size: 0.75rem; color: var(--muted); }
.cell__badge {
  position: absolute; left: 4px; bottom: 4px;
  display: inline-flex; align-items: center; gap: 3px;
  background: rgba(0, 0, 0, 0.7); color: #fff;
  font-size: 0.66rem; padding: 2px 6px; border-radius: 6px;
}
.cell__pin {
  position: absolute; top: 4px; right: 4px; z-index: 2;
  display: grid; place-items: center; padding: 5px;
  background: rgba(0, 0, 0, 0.55); color: #fff; border-radius: 999px;
  opacity: 0; transition: opacity 0.15s;
}
.cell--published:hover .cell__pin, .cell__pin:focus-visible { opacity: 1; }
/* Épinglé : icône toujours visible, comme le pictogramme d'Instagram. */
.cell__pin--on { opacity: 1; background: transparent; filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.8)); }
.cell__pin--on:hover { background: rgba(0, 0, 0, 0.55); filter: none; }
.cell__pin-off { display: none; }
.cell__pin--on:hover .cell__pin-off { display: block; }
.cell__pin--on:hover .cell__pin-on { display: none; }
.cell__pin-on { fill: currentColor; }
/* Écrans tactiles (pas de survol) : bouton discret mais toujours accessible. */
@media (hover: none) { .cell__pin { opacity: 0.75; } .cell__pin--on { opacity: 1; } }
.cell__count { position: absolute; top: 4px; right: 4px; background: rgba(0,0,0,0.7); color: #fff; font-size: 0.66rem; padding: 1px 5px; border-radius: 6px; }
.spin { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
