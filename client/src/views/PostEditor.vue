<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useMediaQuery, useElementSize } from '@vueuse/core';
import draggable from 'vuedraggable';
import { Trash2, Upload, X, Heart, MessageCircle, Send, Bookmark, MoreHorizontal, ChevronLeft, ChevronRight, Pencil, Smile, Instagram, Facebook } from 'lucide-vue-next';
import ImageEditor from '@/components/ImageEditor.vue';
import FramedVideo from '@/components/FramedVideo.vue';
import EmojiPicker from 'vue3-emoji-picker';
import 'vue3-emoji-picker/css';
import { api, uploadToS3 } from '@/api/client';
import { usePostsStore, type PostPayload } from '@/stores/posts';
import { useFeedStore } from '@/stores/feed';
import { sliceImage, stitchSlices } from '@/lib/image';
import { renderOverlayLayer, renderCoverImage } from '@/lib/renderOverlay';
import { FRAMES, parseRatio, type Frame } from '@/lib/frames';
import type { EditRecipe, Platform, PresignUploadResponse } from '@shared/types';

interface EditableMedia {
  s3Key: string;
  url: string;
  mediaType: 'image' | 'video';
  orderIndex: number;
  originalS3Key?: string | null;
  originalUrl?: string;
  editRecipe?: EditRecipe | null;
}

const route = useRoute();
const router = useRouter();
const postsStore = usePostsStore();
const feedStore = useFeedStore();

// Une « connexion » = un compte Instagram + sa Page Facebook (même page_id).
// On groupe les comptes par page_id pour proposer un seul choix par connexion.
interface Connection {
  id: string; // id représentatif (ligne Instagram en priorité)
  label: string;
  igId?: string;
  fbId?: string;
  igAccountId?: string; // id de la ligne Instagram (pour l'aperçu)
}
const connections = computed<Connection[]>(() => {
  const byPage = new Map<string, Connection>();
  for (const a of feedStore.accounts) {
    if (a.kind !== 'connected') continue;
    const key = a.pageId ?? a.id;
    let c = byPage.get(key);
    if (!c) { c = { id: '', label: '' }; byPage.set(key, c); }
    if (a.platform === 'instagram') { c.igId = a.id; c.igAccountId = a.id; c.label = '@' + (a.username ?? a.externalId); }
    if (a.platform === 'facebook') { c.fbId = a.id; if (!c.label) c.label = a.username ?? a.externalId; }
  }
  for (const c of byPage.values()) c.id = c.igId ?? c.fbId ?? '';
  return [...byPage.values()];
});
// Connexion choisie pour ce post (id représentatif).
const accountId = ref<string>('');
const currentConnection = computed<Connection | undefined>(
  () => connections.value.find((c) => c.id === accountId.value) ?? connections.value[0],
);
// Retrouve la connexion à partir d'un id de compte quelconque (IG ou FB).
function connectionForAccount(accId: string | null): Connection | undefined {
  if (!accId) return undefined;
  return connections.value.find((c) => c.id === accId || c.igId === accId || c.fbId === accId);
}
// Compte Instagram affiché dans l'aperçu (celui de la connexion choisie).
const igAccount = computed(() => {
  const igId = currentConnection.value?.igAccountId;
  return feedStore.accounts.find((a) => a.id === igId)
    ?? feedStore.accounts.find((a) => a.platform === 'instagram');
});
const previewName = computed(() => igAccount.value?.username ?? 'ton_compte');
const previewAvatar = computed(() => igAccount.value?.profilePicUrl ?? null);

const id = computed(() => (route.params.id as string) || null);
const isEdit = computed(() => !!id.value);

const caption = ref('');
const targets = ref<Platform[]>(['instagram']);
const scheduledAt = ref<string>(''); // datetime-local
const autoPublish = ref(false);
const media = ref<EditableMedia[]>([]);
const uploading = ref(false);
const saving = ref(false);
const error = ref('');

// Mobile : titre en tête, aperçu 70 % à gauche, Plateformes + Cadre à droite, reste pleine largeur
// (réagencement via grid-areas). Sert aussi à raccourcir le libellé du bouton « Publier ».
const isMobile = useMediaQuery('(max-width: 860px)');

// La carte Visuels comble la colonne la plus courte : sous le Cadre quand l'aperçu est haut
// (portrait), sous l'aperçu quand la colonne Plateformes+Cadre est plus haute. On mesure les deux
// hauteurs réelles (la hauteur de l'aperçu dépend du ratio du visuel) et on place Visuels dans la
// plus courte — ce qui minimise la hauteur totale du bloc.
const previewRef = ref<HTMLElement | null>(null);
const sideRef = ref<HTMLElement | null>(null);
const { height: previewH } = useElementSize(previewRef);
const { height: sideH } = useElementSize(sideRef);
const visuelsUnderPreview = computed(() => isMobile.value && sideH.value > previewH.value);

// Cadre « puzzle » (uniquement à la création). 1×1 = publication simple.
const frame = ref<Frame>(FRAMES[0]);
const isPuzzle = computed(() => frame.value.rows * frame.value.cols > 1);
// Source à découper : la 1ʳᵉ image ajoutée.
const sourceImage = computed(() => media.value.find((m) => m.mediaType === 'image') ?? null);
const sourceIndex = computed(() => media.value.findIndex((m) => m.mediaType === 'image'));
// Ratio du cadre complet : chaque cellule est en 3:4 → (3·cols):(4·rows).
const frameAspect = computed(() => (3 * frame.value.cols) / (4 * frame.value.rows));

// Composition du visuel puzzle : déléguée à ImageEditor (au ratio du cadre).
// On garde le résultat composé (blob au ratio du cadre + recette ré-éditable).
const editingPuzzle = ref(false);
const composedPuzzle = ref<{ url: string; blob: Blob; recipe: EditRecipe | null } | null>(null);
// Recette du puzzle conservée au-delà de la composition courante (survit à un changement de
// nombre de publications) : sert à pré-remplir l'éditeur pour recomposer fidèlement (fond, etc.).
const puzzleRecipe = ref<EditRecipe | null>(null);
// Image source originale du puzzle (non cuite) : base ré-éditable, indépendante des tranches.
const puzzleOriginal = ref<{ s3Key: string | null; url: string } | null>(null);
// Si on édite un groupe existant : son group_id (sinon null = création).
const groupEditId = ref<string | null>(null);
// L'UI puzzle (sélecteur de cadre, composition) est dispo à la création ET sur un groupe existant.
const showFrameUI = computed(() => !isEdit.value || !!groupEditId.value);

// --- Cibles & formats de cadre ---------------------------------------------
const hasIG = computed(() => targets.value.includes('instagram'));
const hasFB = computed(() => targets.value.includes('facebook'));
// Puzzle (mosaïque de la grille Instagram) : seulement quand Facebook n'est PAS ciblé.
const canPuzzle = computed(() => showFrameUI.value && hasIG.value && !hasFB.value);
// Autres formats de cadre (ratios) : seulement quand Instagram n'est PAS ciblé (Facebook seul).
const showFormatUI = computed(() => !isEdit.value && hasFB.value && !hasIG.value);

// Formats proposés quand Facebook est seul ciblé (largeur/hauteur).
const SINGLE_FORMATS: { key: string; label: string; ratio: number }[] = [
  { key: '4:5', label: 'Portrait 4:5', ratio: 4 / 5 },
  { key: '1:1', label: 'Carré 1:1', ratio: 1 },
  { key: '16:9', label: 'Paysage 16:9', ratio: 16 / 9 },
  { key: '3:4', label: 'Portrait 3:4', ratio: 3 / 4 },
];
const singleFormat = ref<number>(3 / 4); // ratio choisi pour une publication Facebook simple

// Ratio effectif de la publication : puzzle, format FB choisi, recette existante, ou défaut IG 3:4.
const currentRatio = computed(() => {
  if (isPuzzle.value) return frameAspect.value;
  if (isEdit.value) return media.value[0]?.editRecipe?.ratio ?? 3 / 4;
  return showFormatUI.value ? singleFormat.value : 3 / 4;
});

// Ratio natif du média (image ou vidéo) à partir de son URL.
function nativeRatioOf(src: string, isVideo: boolean): Promise<number | null> {
  return new Promise((res) => {
    if (isVideo) {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = () => res(v.videoHeight ? v.videoWidth / v.videoHeight : null);
      v.onerror = () => res(null);
      v.src = src;
    } else {
      const img = new Image();
      img.onload = () => res(img.naturalHeight ? img.naturalWidth / img.naturalHeight : null);
      img.onerror = () => res(null);
      img.src = src;
    }
  });
}
// « Original » : cale le format sur la taille native du 1ᵉʳ visuel (aucun rognage).
async function selectOriginalFormat(): Promise<void> {
  const m = media.value[0];
  if (!m) return;
  const r = await nativeRatioOf(m.originalUrl ?? m.url, m.mediaType === 'video');
  if (r) selectFormat(r);
}
// Ratio personnalisé saisi (« 3:2 », « 16/9 », « 1.5 »).
const customRatio = ref('');
function applyCustomFormat(): void {
  const r = parseRatio(customRatio.value);
  if (r) selectFormat(r);
}
// Libellé lisible d'un ratio (un preset connu, sinon « 1.46:1 »).
function ratioLabel(r: number): string {
  const preset = SINGLE_FORMATS.find((f) => Math.abs(f.ratio - r) < 0.005);
  return preset ? preset.label : `${r.toFixed(2)}:1`;
}

// Changer de format : le recadrage dépend du ratio, donc on réinitialise l'édition de l'image
// (elle sera re-conformée au nouveau ratio à l'enregistrement).
function selectFormat(ratio: number): void {
  singleFormat.value = ratio;
  const m = media.value[0];
  if (m && m.mediaType === 'image' && m.editRecipe) {
    m.s3Key = m.originalS3Key ?? m.s3Key;
    m.url = m.originalUrl ?? m.url;
    m.editRecipe = null;
  }
}

// Recette « vide » qui ne porte que le ratio (image conformée sans édition manuelle) : permet
// de retrouver le format à la ré-ouverture et d'informer la compo serveur des vidéos.
function blankRecipe(ratio: number): EditRecipe {
  return {
    rotation: 0, zoom: 1, pan: { x: 0, y: 0 },
    adj: { brightness: 100, contrast: 100, saturate: 100 },
    preset: 'none', overlays: [], emojis: [], frame: null, bg: null, crop: null, trim: null, ratio,
  };
}

// Ajouter Facebook retire le puzzle (concept propre à la grille Instagram).
watch(hasFB, (fb) => {
  if (fb && isPuzzle.value) { frame.value = FRAMES[0]; composedPuzzle.value = null; }
});

// La composition est spécifique au cadre + image : on la réinitialise quand l'un change
// (sauf quand c'est l'éditeur lui-même qui fournit une nouvelle composition).
function selectFrame(f: Frame): void {
  frame.value = f;
  composedPuzzle.value = null;
}


const captionCount = computed(() => caption.value.length);

// Sélecteur d'émojis pour la légende (banque complète + recherche, insertion au curseur).
const captionEl = ref<HTMLTextAreaElement | null>(null);
const emojiPickerOpen = ref(false);
function insertEmoji(char: string): void {
  const el = captionEl.value;
  const start = el?.selectionStart ?? caption.value.length;
  const end = el?.selectionEnd ?? caption.value.length;
  caption.value = caption.value.slice(0, start) + char + caption.value.slice(end);
  nextTick(() => {
    if (!el) return;
    const pos = start + char.length;
    el.focus();
    el.setSelectionRange(pos, pos);
  });
}
function onSelectEmoji(emoji: { i: string }): void {
  insertEmoji(emoji.i);
}

// Carrousel de l'aperçu.
const carouselIdx = ref(0);
const currentMedia = computed(() => media.value[carouselIdx.value] ?? null);
// Média à jouer en direct : base vidéo, ou image avec au moins une vidéo posée (non aplatie).
function hasLiveVideo(m: { mediaType: 'image' | 'video'; editRecipe?: EditRecipe | null }): boolean {
  return m.mediaType === 'video' || !!m.editRecipe?.overlays?.some((o) => o.mediaType === 'video');
}
watch(
  () => media.value.length,
  (len) => { if (carouselIdx.value >= len) carouselIdx.value = Math.max(0, len - 1); },
);
function nextMedia(): void {
  if (media.value.length > 1) carouselIdx.value = (carouselIdx.value + 1) % media.value.length;
}
function prevMedia(): void {
  if (media.value.length > 1) carouselIdx.value = (carouselIdx.value - 1 + media.value.length) % media.value.length;
}

// L'auto-publication n'a de sens que si une date est planifiée.
watch(scheduledAt, (v) => { if (!v) autoPublish.value = false; });

function toggleTarget(p: Platform): void {
  targets.value = targets.value.includes(p) ? targets.value.filter((t) => t !== p) : [...targets.value, p];
}

// Registre des object URLs créés localement (aperçus), révoqués au démontage de la vue pour
// éviter les fuites mémoire (chaque blob retenu peut peser plusieurs Mo, surtout les vidéos).
const objectUrls = new Set<string>();
function makeObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  objectUrls.add(url);
  return url;
}
onBeforeUnmount(() => {
  for (const u of objectUrls) URL.revokeObjectURL(u);
  objectUrls.clear();
});

/** Upload un fichier/blob vers Cellar et renvoie sa clé + une URL d'aperçu locale. */
async function uploadImage(file: File | Blob): Promise<{ s3Key: string; url: string }> {
  const type = file.type || 'image/png';
  const { uploadUrl, s3Key } = await api.post<PresignUploadResponse>('/media/presign', { contentType: type });
  await uploadToS3(uploadUrl, file instanceof File ? file : new File([file], 'upload', { type }));
  return { s3Key, url: makeObjectUrl(file) };
}

async function onFiles(e: Event): Promise<void> {
  const files = (e.target as HTMLInputElement).files;
  if (!files?.length) return;
  uploading.value = true;
  error.value = '';
  try {
    for (const file of Array.from(files)) {
      const { s3Key, url } = await uploadImage(file);
      const isImage = !file.type.startsWith('video');
      media.value.push({
        s3Key,
        url,
        mediaType: isImage ? 'image' : 'video',
        orderIndex: media.value.length,
        originalS3Key: s3Key, // pas encore édité : l'original = l'image elle-même
        originalUrl: url,
        editRecipe: null,
      });
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    uploading.value = false;
    (e.target as HTMLInputElement).value = '';
  }
  // La source a changé : composition + recette/original périmés.
  composedPuzzle.value = null;
  puzzleRecipe.value = null;
  puzzleOriginal.value = null;
}

function removeMedia(idx: number): void {
  media.value.splice(idx, 1);
  composedPuzzle.value = null;
  puzzleRecipe.value = null;
  puzzleOriginal.value = null;
}

// Édition d'image non-destructive (recadrage / filtres / surimpression)
const editingIndex = ref<number | null>(null);
const editingMedia = computed(() => (editingIndex.value !== null ? media.value[editingIndex.value] : null));
const editorSrc = computed(() => editingMedia.value?.originalUrl ?? editingMedia.value?.url ?? '');
const editorRecipe = computed(() => editingMedia.value?.editRecipe ?? null);

/** Depuis l'éditeur : remplace le visuel par une vidéo (la publication devient une vidéo). */
async function onEditorVideo(file: File): Promise<void> {
  const idx = editingIndex.value;
  editingIndex.value = null;
  if (idx === null) return;
  // Une vidéo ne peut pas être un puzzle : on repasse en publication simple.
  frame.value = FRAMES[0];
  composedPuzzle.value = null;
  uploading.value = true;
  error.value = '';
  try {
    const { s3Key, url } = await uploadImage(file);
    const old = media.value[idx];
    media.value[idx] = {
      s3Key,
      url,
      mediaType: 'video',
      orderIndex: old?.orderIndex ?? idx,
      originalS3Key: null,
      originalUrl: url,
      editRecipe: null,
    };
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    uploading.value = false;
  }
}

/**
 * Édition vidéo : INSTANTANÉ. On stocke seulement la recette ; l'aperçu (FramedVideo) la rejoue
 * en direct. La vidéo finale (MP4) n'est composée qu'à la publication, côté serveur (le PNG des
 * calques est rendu à l'enregistrement, cf. prepareVideoBakes).
 */
function onEditedVideo(recipe: EditRecipe): void {
  const idx = editingIndex.value;
  editingIndex.value = null;
  if (idx === null) return;
  const old = media.value[idx];
  const ratio = recipe.ratio ?? currentRatio.value;
  if (showFormatUI.value && recipe.ratio) singleFormat.value = recipe.ratio; // garde le sélecteur en phase
  if (old) media.value[idx] = { ...old, editRecipe: { ...recipe, ratio } };
}

/**
 * À l'enregistrement : pour chaque vidéo éditée, on rend le PNG des calques statiques (overlays
 * image + émojis + cadre) et on stocke sa clé + la durée dans la recette. Le serveur les utilise
 * pour composer la vidéo finale au moment de publier. Rapide (canvas.toBlob + 1 upload).
 */
async function prepareVideoBakes(): Promise<void> {
  for (const m of media.value) {
    if (m.mediaType !== 'video' || !m.editRecipe) continue;
    const ratio = m.editRecipe.ratio ?? currentRatio.value;
    const layer = await renderOverlayLayer({ src: m.originalUrl ?? m.url, recipe: m.editRecipe, ratio });
    let bakePngKey: string | null = null;
    if (layer.pngBlob) {
      const up = await uploadImage(new File([layer.pngBlob], 'overlay.png', { type: 'image/png' }));
      bakePngKey = up.s3Key;
    }
    m.editRecipe = { ...m.editRecipe, ratio, bakePngKey, bakeDurationSec: layer.durationSec };
  }
}

/**
 * À l'enregistrement : conforme au cadre 3:4 (cover) les images jamais passées par l'éditeur.
 * Sans ça, c'est le fichier brut (souvent paysage) qui partait sur Instagram — affiché « pleine
 * largeur » avec des bandes — alors que l'aperçu (object-fit: cover) laissait croire à un beau 3:4.
 * On garde l'original (originalS3Key) pour une ré-édition fidèle.
 */
async function prepareImageConform(): Promise<void> {
  const ratio = currentRatio.value;
  for (const m of media.value) {
    // On ne conforme que les images brutes : jamais éditées (pas de recette) et dont la clé
    // publiée est encore l'original. Après conformation s3Key ≠ originalS3Key → ignorée ensuite.
    if (m.mediaType !== 'image' || m.editRecipe || m.s3Key !== m.originalS3Key) continue;
    const blob = await renderCoverImage(m.originalUrl ?? m.url, ratio);
    const { s3Key, url } = await uploadImage(new File([blob], 'cover.jpg', { type: 'image/jpeg' }));
    m.originalS3Key = m.originalS3Key ?? m.s3Key;
    m.originalUrl = m.originalUrl ?? m.url;
    m.s3Key = s3Key;
    m.url = url;
    // Hors 3:4 (formats Facebook), on mémorise le ratio pour la ré-ouverture.
    if (ratio !== 3 / 4) m.editRecipe = blankRecipe(ratio);
  }
}

/** Remplace le média édité par l'image aplatie (édition non-destructive). */
async function replaceEditedMedia(idx: number, blob: Blob, recipe: EditRecipe): Promise<void> {
  uploading.value = true;
  error.value = '';
  try {
    const { s3Key, url } = await uploadImage(new File([blob], 'edit.jpg', { type: 'image/jpeg' }));
    const old = media.value[idx];
    media.value[idx] = {
      s3Key, // image aplatie (affichée / publiée)
      url,
      mediaType: 'image',
      orderIndex: old.orderIndex,
      originalS3Key: old.originalS3Key ?? old.s3Key, // garde l'original d'origine
      originalUrl: old.originalUrl ?? old.url,
      editRecipe: { ...recipe, ratio: recipe.ratio ?? currentRatio.value },
    };
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    uploading.value = false;
  }
}

/**
 * Résultat de l'éditeur. Selon le nombre de publications choisi dans l'éditeur :
 * 1 → publication simple (on remplace le média) ; >1 → puzzle (visuel composé à découper).
 */
async function applyEditorResult(
  payload: { blob: Blob; recipe: EditRecipe; cols: number; rows: number },
  idx: number,
): Promise<void> {
  editingIndex.value = null;
  editingPuzzle.value = false;
  if (payload.cols * payload.rows > 1) {
    const match = FRAMES.find((f) => f.cols === payload.cols && f.rows === payload.rows);
    if (match) frame.value = match;
    composedPuzzle.value = { url: makeObjectUrl(payload.blob), blob: payload.blob, recipe: payload.recipe };
    puzzleRecipe.value = payload.recipe; // survit à un futur changement de nombre de publications
    // Mémorise la source originale (non cuite) pour la persistance/ré-édition.
    const src = media.value[idx >= 0 ? idx : sourceIndex.value];
    if (src) puzzleOriginal.value = { s3Key: src.originalS3Key ?? src.s3Key ?? null, url: src.originalUrl ?? src.url };
  } else {
    frame.value = FRAMES[0]; // publication simple
    composedPuzzle.value = null;
    // Format changé dans l'éditeur (Facebook) : on garde le sélecteur en phase.
    if (showFormatUI.value && payload.recipe.ratio) singleFormat.value = payload.recipe.ratio;
    if (idx >= 0) await replaceEditedMedia(idx, payload.blob, payload.recipe);
  }
}

// Convertit un ISO (UTC) vers la valeur locale attendue par <input datetime-local>
// (heure murale locale, sans fuseau) — sinon l'heure affichée est décalée du fuseau.
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function buildPayload(): PostPayload {
  return {
    caption: caption.value,
    targets: targets.value,
    accountId: currentConnection.value?.id ?? null,
    scheduledAt: scheduledAt.value ? new Date(scheduledAt.value).toISOString() : null,
    autoPublish: autoPublish.value,
    media: media.value.map((m, i) => ({
      s3Key: m.s3Key,
      mediaType: m.mediaType,
      orderIndex: i,
      originalS3Key: m.originalS3Key ?? null,
      editRecipe: m.editRecipe ?? null,
    })),
  };
}

/** Enregistre le post (création ou MAJ) et renvoie son id. */
async function persist(): Promise<string> {
  await prepareImageConform(); // conforme au cadre 3:4 les images jamais éditées (cover)
  await prepareVideoBakes(); // rend/stocke le PNG des calques des vidéos éditées (pour la compo serveur)
  if (id.value) { await postsStore.update(id.value, buildPayload()); return id.value; }
  const p = await postsStore.create(buildPayload());
  return p.id;
}

/** Retour à la grille en restaurant le compte + la plateforme du post. */
function backToGrid(refresh = false): void {
  const plat: Platform = targets.value[0] ?? 'instagram';
  const conn = currentConnection.value;
  const account = plat === 'facebook' ? (conn?.fbId ?? conn?.id) : (conn?.igId ?? conn?.id);
  const query: Record<string, string> = { platform: plat };
  if (account) query.account = account;
  if (refresh) query.refresh = '1';
  router.push({ name: 'grid', query });
}

const publishing = ref(false);
const publishMsg = ref('');
/** Étape de publication en cours, affichée dans l'overlay bloquant. */
const publishStep = ref('');

/** Libellé des plateformes ciblées, pour les confirmations (« Instagram et Facebook »). */
function platformsLabel(): string {
  const names = targets.value.map((t) => (t === 'instagram' ? 'Instagram' : 'Facebook'));
  return names.join(' et ') || 'la plateforme choisie';
}
/** Date planifiée formatée (vide si pas de planification). */
function scheduledLabel(): string {
  if (!scheduledAt.value) return '';
  return new Date(scheduledAt.value).toLocaleString('fr-FR', {
    day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit',
  });
}

async function publishNow(): Promise<void> {
  if (!targets.value.length) { error.value = 'Choisis au moins une plateforme cible.'; return; }
  if (!media.value.length) { error.value = 'Ajoute au moins un visuel.'; return; }
  if (isPuzzle.value) { error.value = 'Utilise « Publier le puzzle » pour une publication en mosaïque.'; return; }
  if (!confirm(`Publier maintenant sur ${platformsLabel()} ? Cette action est irréversible.`)) return;
  publishing.value = true;
  error.value = '';
  publishMsg.value = '';
  publishStep.value = 'Préparation du visuel…';
  try {
    const postId = await persist();
    publishStep.value = `Envoi à ${platformsLabel()}…`;
    const res = await postsStore.publish(postId);
    if (res.ok) {
      backToGrid(true);
    } else {
      publishMsg.value = res.results
        .filter((r) => !r.ok)
        .map((r) => `${r.platform === 'instagram' ? 'Instagram' : 'Facebook'} : ${r.error}`)
        .join(' — ');
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    publishing.value = false;
  }
}

/**
 * Découpe le visuel et persiste le groupe « puzzle » (création ou mise à jour). Renvoie l'id du
 * groupe. Ne navigue pas : réutilisé par « Enregistrer » et « Publier le puzzle ».
 */
async function persistPuzzle(): Promise<string> {
  const src = sourceImage.value;
  if (!src) throw new Error('Ajoute un visuel à découper.');
  // Visuel à découper : le composé (cadré dans l'éditeur) sinon l'image brute. Dans les deux cas
  // sliceImage recadre en « cover » sur le ratio exact du cadre avant de découper.
  const blob = composedPuzzle.value?.blob ?? await (await fetch(src.url)).blob();
  const slices = await sliceImage(blob, frame.value.rows, frame.value.cols);
  const uploaded = await Promise.all(slices.map((s) => uploadImage(s)));
  // On garde l'original (non cuit) + la recette sur chaque tranche afin de pouvoir ré-éditer
  // fidèlement (le fond reste un fond, pas des pixels). Original = la source brute du puzzle.
  const origKey = puzzleOriginal.value?.s3Key ?? src.originalS3Key ?? src.s3Key ?? null;
  const recipe = composedPuzzle.value?.recipe ?? puzzleRecipe.value ?? null;
  const payload = {
    caption: caption.value,
    targets: targets.value,
    accountId: currentConnection.value?.id ?? null,
    scheduledAt: scheduledAt.value ? new Date(scheduledAt.value).toISOString() : null,
    autoPublish: autoPublish.value,
    rows: frame.value.rows,
    cols: frame.value.cols,
    slices: uploaded.map((u) => ({ s3Key: u.s3Key, originalS3Key: origKey, editRecipe: recipe })),
  };
  if (groupEditId.value) {
    await postsStore.updateGroup(groupEditId.value, payload);
    return groupEditId.value;
  }
  const created = await postsStore.createGroup(payload);
  const gid = created[0]?.groupId ?? '';
  groupEditId.value = gid;
  return gid;
}

/** Enregistre le groupe « puzzle » puis revient à la grille. */
async function savePuzzle(): Promise<void> {
  saving.value = true;
  error.value = '';
  try {
    await persistPuzzle();
    backToGrid();
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    saving.value = false;
  }
}

/** Publie immédiatement toutes les tranches du puzzle (dans l'ordre inverse, côté serveur). */
async function publishPuzzleNow(): Promise<void> {
  if (!targets.value.length) { error.value = 'Choisis au moins une plateforme cible.'; return; }
  if (!sourceImage.value) { error.value = 'Ajoute un visuel à découper.'; return; }
  const n = frame.value.rows * frame.value.cols;
  if (!confirm(`Publier maintenant les ${n} tranches du puzzle sur ${platformsLabel()} ? Elles seront postées dans l'ordre pour reconstituer l'image. Cette action est irréversible.`)) return;
  publishing.value = true;
  error.value = '';
  publishMsg.value = '';
  publishStep.value = `Découpe et envoi des ${n} tranches…`;
  try {
    const gid = await persistPuzzle();
    publishStep.value = `Publication des ${n} tranches sur ${platformsLabel()}… (cela peut prendre un moment)`;
    const res = await postsStore.publishGroup(gid);
    if (res.ok) {
      backToGrid(true);
    } else {
      const failed = res.slices.find((s) => !s.ok);
      const done = res.slices.filter((s) => s.ok).length;
      publishMsg.value = `${done}/${n} tranche(s) publiée(s). Échec : ${failed?.error ?? 'erreur inconnue'}. Relance pour reprendre.`;
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    publishing.value = false;
  }
}

async function save(): Promise<void> {
  if (!targets.value.length) {
    error.value = 'Choisis au moins une plateforme cible.';
    return;
  }
  // Programmer une publication = action à confirmer (un enregistrement en simple brouillon, non).
  if (scheduledAt.value && !confirm(
    `Programmer cette publication pour le ${scheduledLabel()} sur ${platformsLabel()} ?`
    + (autoPublish.value ? ' Elle sera postée automatiquement à cette date.' : '')
  )) return;
  if (isPuzzle.value) return savePuzzle();
  saving.value = true;
  error.value = '';
  try {
    if (groupEditId.value && id.value) {
      // Un groupe a été ramené à une publication simple : on supprime le groupe et on crée un post simple.
      await postsStore.remove(id.value);
      await postsStore.create(buildPayload());
    } else {
      await persist();
    }
    backToGrid();
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    saving.value = false;
  }
}

async function destroy(): Promise<void> {
  if (!id.value || !confirm('Supprimer cette publication ?')) return;
  await postsStore.remove(id.value);
  backToGrid();
}

/** Charge un groupe puzzle existant : recompose le visuel et prépare l'UI multi-publication. */
async function loadGroupForEdit(groupId: string): Promise<void> {
  groupEditId.value = groupId;
  await postsStore.fetchAll();
  const slices = postsStore.posts
    .filter((p) => p.groupId === groupId)
    .sort((a, b) => (a.groupIndex ?? 0) - (b.groupIndex ?? 0));
  if (!slices.length) return;
  const rows = slices[0].groupRows ?? 1;
  const cols = slices[0].groupCols ?? 1;
  frame.value = FRAMES.find((f) => f.rows === rows && f.cols === cols) ?? FRAMES[0];
  caption.value = slices[0].caption;
  const urls = slices.map((s) => s.media[0]?.url).filter((u): u is string => !!u);
  // Original (non cuit) + recette stockés sur la 1re tranche (groupes créés après le correctif).
  const first = slices[0].media[0];
  const recipe = first?.editRecipe ?? null;
  const origUrl = first?.originalUrl ?? null;
  const origKey = first?.originalS3Key ?? null;
  try {
    // Aperçu composé : on recolle les tranches cuites (montre le rendu courant, fond compris).
    const blob = await stitchSlices(urls, rows, cols);
    const stitchedUrl = makeObjectUrl(blob);
    if (recipe && origUrl) {
      // Reconstruction fidèle : la base ré-éditable est l'ORIGINAL, le fond/recadrage vient de
      // la recette (le fond reste un fond, pas des pixels cuits).
      puzzleRecipe.value = recipe;
      puzzleOriginal.value = { s3Key: origKey, url: origUrl };
      composedPuzzle.value = { url: stitchedUrl, blob, recipe };
      media.value = [{
        s3Key: origKey ?? '', url: origUrl, mediaType: 'image', orderIndex: 0,
        originalS3Key: origKey, originalUrl: origUrl, editRecipe: recipe,
      }];
    } else {
      // Ancien groupe sans original/recette : ancien comportement (recollage cuit).
      composedPuzzle.value = { url: stitchedUrl, blob, recipe: null };
      media.value = [{
        s3Key: '', url: stitchedUrl, mediaType: 'image', orderIndex: 0,
        originalS3Key: null, originalUrl: stitchedUrl, editRecipe: null,
      }];
    }
  } catch (err) {
    error.value = (err as Error).message;
  }
}

onMounted(async () => {
  if (!feedStore.accounts.length) await feedStore.fetchAccounts().catch(() => {});
  if (id.value) {
    const post = await postsStore.get(id.value);
    caption.value = post.caption;
    targets.value = post.targets.length ? post.targets : ['instagram'];
    accountId.value = connectionForAccount(post.accountId)?.id ?? connections.value[0]?.id ?? '';
    scheduledAt.value = post.scheduledAt ? toLocalInput(post.scheduledAt) : '';
    autoPublish.value = post.autoPublish;
    if (post.groupId) {
      // Édition d'un groupe puzzle : on recolle les tranches pour retrouver le visuel composé.
      await loadGroupForEdit(post.groupId);
    } else {
      media.value = post.media.map((m) => ({
        s3Key: m.s3Key,
        url: m.url ?? '',
        mediaType: m.mediaType,
        orderIndex: m.orderIndex,
        originalS3Key: m.originalS3Key ?? null,
        originalUrl: m.originalUrl,
        editRecipe: m.editRecipe ?? null,
      }));
      // Restaure le format choisi (ratio mémorisé dans la recette) pour l'aperçu.
      const r0 = media.value[0]?.editRecipe?.ratio;
      if (r0) singleFormat.value = r0;
    }
  } else {
    // Nouveau post : compte + plateforme repris de la grille (query).
    const qAccount = route.query.account as string | undefined;
    const qPlatform = route.query.platform as Platform | undefined;
    accountId.value = connectionForAccount(qAccount ?? null)?.id ?? connections.value[0]?.id ?? '';
    if (qPlatform === 'instagram' || qPlatform === 'facebook') targets.value = [qPlatform];
  }
});
</script>

<template>
  <div class="editor" :class="{ 'ed-vl': visuelsUnderPreview }">
    <!-- Titre : pleine largeur, au-dessus de tout. -->
    <div class="editor__title row">
      <h1 style="margin: 0;">{{ isEdit ? 'Modifier' : 'Nouvelle publication' }}</h1>
      <div class="spacer" />
      <button v-if="isEdit" class="btn-danger" @click="destroy"><Trash2 :size="16" /></button>
    </div>

    <!-- Colonne de droite (mobile) : Plateformes + Cadre regroupés, alignés en haut à côté de
         l'aperçu. En desktop, display:contents efface ce conteneur (cartes replacées par zones). -->
    <div class="editor__side" ref="sideRef">
    <!-- Plateformes (conditionne puzzle (IG) / formats (FB)) -->
    <div class="card editor__plat">
      <label>Plateformes</label>
      <div class="row plat-row">
        <button :class="targets.includes('instagram') ? 'btn-primary' : 'btn-ghost'" @click="toggleTarget('instagram')">
          <Instagram :size="18" class="plat-ico" /><span class="plat-txt">Instagram</span>
        </button>
        <button :class="targets.includes('facebook') ? 'btn-primary' : 'btn-ghost'" @click="toggleTarget('facebook')">
          <Facebook :size="18" class="plat-ico" /><span class="plat-txt">Facebook</span>
        </button>
      </div>
      <p v-if="!targets.length" class="muted" style="margin: 0.5rem 0 0; font-size: 0.82rem;">Choisis au moins une plateforme.</p>
      <p v-else-if="hasIG && hasFB" class="muted" style="margin: 0.5rem 0 0; font-size: 0.82rem;">
        Instagram + Facebook : publication simple au format Instagram (3:4). Puzzle et autres formats indisponibles.
      </p>
    </div>

    <!-- Cadre / puzzle : seulement quand Instagram est ciblé sans Facebook -->
    <div v-if="canPuzzle" class="card editor__cadre">
      <label>Cadre</label>
      <p class="muted" style="margin: 0 0 0.7rem; font-size: 0.84rem;">
        Répartis un même visuel sur plusieurs publications. Chaque tranche devient un post à
        publier dans l'ordre pour reconstituer l'image sur ton profil.
      </p>
      <div class="frames">
        <button
          v-for="f in FRAMES"
          :key="f.label"
          class="frame-btn"
          :class="{ on: frame.rows === f.rows && frame.cols === f.cols }"
          @click="selectFrame(f)"
        >
          <span class="frame-grid" :style="{ gridTemplateColumns: `repeat(${f.cols}, 1fr)`, gridTemplateRows: `repeat(${f.rows}, 1fr)` }">
            <i v-for="n in f.rows * f.cols" :key="n" />
          </span>
          <span class="frame-label">{{ f.label }}</span>
        </button>
      </div>
      <p v-if="isPuzzle" class="muted" style="margin: 0.7rem 0 0; font-size: 0.84rem;">
        {{ frame.rows * frame.cols }} publications seront créées. La légende sera placée sur la
        première. « Enregistrer » les met en brouillon ; « Publier le puzzle » les poste toutes
        dans l'ordre pour reconstituer l'image sur ta grille.
      </p>
    </div>

    <!-- Format de cadre : seulement quand Facebook est ciblé sans Instagram -->
    <div v-if="showFormatUI" class="card editor__cadre">
      <label>Format</label>
      <p class="muted" style="margin: 0 0 0.7rem; font-size: 0.84rem;">
        Facebook accepte d'autres ratios que la grille Instagram. Choisis le cadre de ta publication.
      </p>
      <div class="frames">
        <button
          v-for="f in SINGLE_FORMATS"
          :key="f.key"
          class="frame-btn fmt-btn"
          :class="{ on: singleFormat === f.ratio }"
          @click="selectFormat(f.ratio)"
        >
          <span class="format-box" :style="{ aspectRatio: String(f.ratio) }" />
          <span class="frame-label">{{ f.label }}</span>
        </button>
      </div>
      <div class="fmt-custom">
        <button class="btn-ghost" :disabled="!media.length" @click="selectOriginalFormat">Taille originale</button>
        <input
          class="fmt-input"
          v-model="customRatio"
          placeholder="Ratio perso. (ex. 3:2)"
          @change="applyCustomFormat"
          @keyup.enter="applyCustomFormat"
        />
        <span class="muted fmt-current">Actuel : {{ ratioLabel(currentRatio) }}</span>
      </div>
    </div>
    </div><!-- /side -->

    <!-- Médias -->
    <div class="card editor__visuels">
      <label>{{ isMobile
        ? (isPuzzle ? 'Visuel à découper' : 'Visuels')
        : (isPuzzle
          ? 'Visuel à découper (1 image — le cadre la répartit sur plusieurs posts)'
          : 'Visuels (image / vidéo, plusieurs = carrousel — glisse pour réordonner)') }}</label>
      <draggable v-model="media" item-key="s3Key" class="media-grid" :animation="180">
        <template #item="{ element: m, index: i }">
          <div class="media-thumb">
            <img v-if="m.mediaType === 'image'" :src="m.url" alt="" crossorigin="anonymous" />
            <video v-else :src="m.url" muted />
            <button class="media-thumb__del" @click.stop="removeMedia(i)"><X :size="14" /></button>
          </div>
        </template>
        <template #footer>
          <label class="media-add">
            <input type="file" accept="image/*,video/mp4,video/quicktime" multiple hidden @change="onFiles" />
            <Upload :size="20" />
            <span>{{ uploading ? 'Envoi…' : 'Ajouter' }}</span>
          </label>
        </template>
      </draggable>
    </div>

    <!-- Légende -->
    <div class="card editor__legende">
      <div class="cap-head">
        <label style="margin: 0;">Légende <span class="muted">({{ captionCount }} caractères)</span></label>
        <button class="btn-ghost cap-emoji" :class="{ on: emojiPickerOpen }" @click="emojiPickerOpen = !emojiPickerOpen">
          <Smile :size="16" /> Émoji
        </button>
      </div>
      <div v-if="emojiPickerOpen" class="cap-picker">
        <EmojiPicker
          :native="true"
          theme="dark"
          :hide-group-names="false"
          :disable-skin-tones="false"
          :static-texts="{ placeholder: 'Rechercher un émoji…', skinTone: 'Teint' }"
          :group-names="{
            smileys_people: 'Visages & personnes',
            animals_nature: 'Animaux & nature',
            food_drink: 'Nourriture & boissons',
            activities: 'Activités',
            travel_places: 'Voyage & lieux',
            objects: 'Objets',
            symbols: 'Symboles',
            flags: 'Drapeaux',
          }"
          @select="onSelectEmoji"
        />
      </div>
      <textarea ref="captionEl" v-model="caption" rows="5" placeholder="Écris ta légende, #hashtags inclus…" />
    </div>

    <!-- Cibles + planification -->
    <div class="card stack editor__planif">
      <div v-if="connections.length">
        <label>Compte</label>
        <select v-model="accountId" class="acct-select">
          <option v-for="c in connections" :key="c.id" :value="c.id">{{ c.label }}</option>
        </select>
      </div>
      <div>
        <label>Planifier (laisser vide = brouillon)</label>
        <input v-model="scheduledAt" type="datetime-local" />
        <label class="auto-pub">
          <input type="checkbox" v-model="autoPublish" :disabled="!scheduledAt" />
          <span>Publier automatiquement à l'heure prévue</span>
        </label>
        <p class="muted" style="margin: 0.4rem 0 0;">
          {{ autoPublish && scheduledAt
            ? 'À l\'heure prévue, la publication sera postée automatiquement.'
            : 'À l\'heure prévue, tu recevras une notification pour publier en 1 clic.' }}
        </p>
      </div>
    </div>

    <!-- Pied : messages + actions (sur une seule ligne ; collé en bas sur mobile). -->
    <div class="editor__foot">
    <p v-if="error" style="color: var(--danger);">{{ error }}</p>
    <p v-if="publishMsg" class="pub-msg">Échec de publication — {{ publishMsg }}</p>

    <div class="row editor__actions">
      <button class="btn-ghost" @click="backToGrid(false)">Annuler</button>
      <div class="spacer" />
      <button class="btn-ghost" :disabled="saving || uploading || publishing" @click="save">
        {{ saving ? 'Enregistrement…' : 'Enregistrer' }}
      </button>
      <button v-if="!isPuzzle" class="btn-primary" :disabled="saving || uploading || publishing" @click="publishNow">
        <Send :size="16" /> {{ publishing ? 'Publication…' : (isMobile ? 'Publier' : 'Publier maintenant') }}
      </button>
      <button v-else class="btn-primary" :disabled="saving || uploading || publishing || !sourceImage" @click="publishPuzzleNow">
        <Send :size="16" /> {{ publishing ? 'Publication…' : (isMobile ? `Puzzle (${frame.rows * frame.cols})` : `Publier le puzzle (${frame.rows * frame.cols})`) }}
      </button>
    </div>
    </div>

    <!-- Aperçu façon publication Instagram -->
    <aside class="editor__preview" ref="previewRef">
      <!-- Aperçu puzzle : visuel composé (via l'éditeur) réparti sur le cadre -->
      <div v-if="isPuzzle" class="puzzle-prev">
        <div class="puzzle-prev__frame" :style="{ aspectRatio: String(frameAspect) }">
          <img v-if="composedPuzzle" :src="composedPuzzle.url" class="puzzle-prev__img" alt="" />
          <img v-else-if="sourceImage" :src="sourceImage.url" class="puzzle-prev__img" alt="" crossorigin="anonymous" />
          <div v-else class="puzzle-prev__empty">Ajoute un visuel</div>
          <span class="puzzle-prev__cuts" :style="{ gridTemplateColumns: `repeat(${frame.cols}, 1fr)`, gridTemplateRows: `repeat(${frame.rows}, 1fr)` }">
            <i v-for="n in frame.rows * frame.cols" :key="n" />
          </span>
        </div>
        <button class="btn-ghost puzzle-edit" :disabled="!sourceImage" style="margin-top: 0.7rem;" @click="editingPuzzle = true">
          <Pencil :size="15" /> {{ composedPuzzle ? 'Modifier le cadre' : 'Composer le cadre (recadrer, fond, filtres…)' }}
        </button>
        <p class="muted" style="font-size: 0.78rem; margin: 0.5rem 0 0;">
          {{ composedPuzzle
            ? 'Visuel composé. Les traits montrent la découpe'
            : 'Non composé : l\'image sera recadrée (cover) automatiquement. Compose pour choisir cadrage, fond, filtres…' }}
          ({{ frame.cols }} col. × {{ frame.rows }} lig.).
        </p>
      </div>

      <div v-else class="ig-post">
        <div class="ig-post__head">
          <span class="ig-post__avatar">
            <img v-if="previewAvatar" :src="previewAvatar" alt="" referrerpolicy="no-referrer" />
          </span>
          <span class="ig-post__user">{{ previewName }}</span>
          <MoreHorizontal :size="18" />
        </div>

        <div class="ig-post__media" :style="{ aspectRatio: String(currentRatio) }" @click="nextMedia">
          <template v-if="currentMedia">
            <FramedVideo
              v-if="hasLiveVideo(currentMedia)"
              :src="currentMedia.url"
              :base-type="currentMedia.mediaType"
              :recipe="currentMedia.editRecipe ?? null"
              :ratio="currentRatio"
            />
            <img v-else :src="currentMedia.url" alt="" crossorigin="anonymous" />
          </template>
          <div v-else class="ig-post__empty">Ajoute un visuel pour l'aperçu</div>
          <button
            v-if="currentMedia"
            class="ig-post__edit"
            :title="currentMedia.mediaType === 'image' ? 'Modifier l\'image' : 'Éditer la vidéo'"
            @click.stop="editingIndex = carouselIdx"
          ><Pencil :size="15" /></button>
          <template v-if="media.length > 1">
            <button class="ig-post__nav ig-post__nav--prev" @click.stop="prevMedia"><ChevronLeft :size="18" /></button>
            <button class="ig-post__nav ig-post__nav--next" @click.stop="nextMedia"><ChevronRight :size="18" /></button>
            <div class="ig-post__dots">
              <i v-for="i in media.length" :key="i" :class="{ on: i - 1 === carouselIdx }" />
            </div>
          </template>
        </div>

        <div class="ig-post__actions">
          <Heart :size="22" />
          <MessageCircle :size="22" />
          <Send :size="22" />
          <span class="spacer" />
          <Bookmark :size="22" />
        </div>

        <div class="ig-post__caption">
          <b>{{ previewName }}</b>
          <span v-if="caption">{{ caption }}</span>
          <span v-else class="muted">Ta légende apparaîtra ici…</span>
        </div>
      </div>
    </aside>

    <!-- Édition image OU vidéo (non-destructif pour la vidéo) — toutes les options -->
    <ImageEditor
      v-if="editingIndex !== null"
      :src="editorSrc"
      :media-type="editingMedia?.mediaType"
      :default-ratio="currentRatio"
      :cols="frame.cols"
      :rows="frame.rows"
      :frames-enabled="canPuzzle && editingMedia?.mediaType !== 'video'"
      :formats-enabled="hasFB && !hasIG"
      :allow-video="editingMedia?.mediaType !== 'video'"
      :recipe="editorRecipe"
      :upload-fn="uploadImage"
      @close="editingIndex = null"
      @save="applyEditorResult($event, editingIndex ?? sourceIndex)"
      @video="onEditorVideo"
      @save-video="onEditedVideo"
    />

    <!-- Composition du visuel puzzle : au ratio du cadre, toutes les options de base -->
    <ImageEditor
      v-if="editingPuzzle && sourceImage"
      :src="sourceImage.url"
      :default-ratio="frameAspect"
      :cols="frame.cols"
      :rows="frame.rows"
      :frames-enabled="true"
      :recipe="composedPuzzle?.recipe ?? puzzleRecipe ?? null"
      :upload-fn="uploadImage"
      @close="editingPuzzle = false"
      @save="applyEditorResult($event, sourceIndex)"
    />

    <!-- Overlay bloquant pendant la publication (action irréversible et parfois longue) -->
    <div v-if="publishing" class="pub-overlay">
      <div class="pub-overlay__box">
        <span class="pub-spinner" />
        <p class="pub-overlay__title">Publication en cours…</p>
        <p class="pub-overlay__step">{{ publishStep }}</p>
        <p class="pub-overlay__hint">Ne ferme pas cette page.</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Desktop : titre pleine largeur en tête, colonne de cartes à gauche, aperçu sticky à droite.
   Chaque carte a sa propre zone → on réagence librement sur mobile sans changer l'ordre desktop. */
.editor {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  grid-template-areas:
    "title   title"
    "plat    preview"
    "visuels preview"
    "cadre   preview"
    "legende preview"
    "planif  preview"
    "foot    preview";
  gap: 1rem 2rem;
  align-items: start;
}
.editor__title   { grid-area: title; }
.editor__plat    { grid-area: plat; }
.editor__visuels { grid-area: visuels; }
.editor__cadre   { grid-area: cadre; }
.editor__legende { grid-area: legende; }
.editor__planif  { grid-area: planif; }
.editor__foot    { grid-area: foot; min-width: 0; }
.editor__preview { grid-area: preview; position: sticky; top: 1rem; }
/* Desktop : le conteneur latéral s'efface, Plateformes et Cadre reprennent leurs zones propres. */
.editor__side { display: contents; }
/* Desktop : boutons plateformes en texte (l'icône n'apparaît qu'en mobile). */
.plat-ico { display: none; }

@media (max-width: 860px) {
  /* Titre pleine largeur en haut ; aperçu 70 % à gauche ; Plateformes + Cadre (30 %) à droite ;
     visuels / légende / planification / actions en pleine largeur dessous. */
  /* Par défaut (aperçu plus haut) : Visuels comble la colonne de droite, sous le Cadre. */
  .editor {
    grid-template-columns: 70% minmax(0, 1fr);
    grid-template-areas:
      "title   title"
      "preview side"
      "preview visuels"
      "legende legende"
      "planif  planif"
      "foot    foot";
    gap: 0.6rem;
  }
  /* Colonne Plateformes+Cadre plus haute que l'aperçu : Visuels passe sous l'aperçu (à gauche). */
  .editor.ed-vl {
    grid-template-areas:
      "title   title"
      "preview side"
      "visuels side"
      "legende legende"
      "planif  planif"
      "foot    foot";
  }
  .editor__preview { position: static; align-self: start; }
  .editor__visuels { align-self: start; }
  /* Carte Visuels compacte : padding réduit et piste média ajustée à la largeur réelle
     (sinon la piste de 90px déborde de la colonne étroite et décale le bouton). */
  .editor__visuels { padding: 0.7rem 0.6rem; }
  .editor__visuels .media-grid { grid-template-columns: repeat(auto-fill, minmax(56px, 1fr)); }
  /* Bouton « Ajouter » compact : icône + texte en ligne, largeur au contenu, centré. */
  .editor__visuels .media-add {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    aspect-ratio: auto; min-height: 0; width: auto; justify-self: center;
    padding: 0.4rem 0.7rem; font-size: 0.72rem;
  }
  .editor__visuels .media-add svg { width: 16px; height: 16px; }
  /* Plateformes + Cadre empilés dans une seule cellule, alignés en haut de l'aperçu. */
  .editor__side { display: flex; flex-direction: column; gap: 0.6rem; grid-area: side; align-self: start; }
  /* Colonne de droite étroite (~30 %) : cartes et boutons compacts, descriptions masquées,
     pour que Plateformes + Cadre tiennent sans élargir la page. */
  .editor__plat, .editor__cadre { padding: 0.7rem 0.6rem; }
  .editor__plat .muted, .editor__cadre .muted { display: none; }
  /* Boutons plateformes en icônes, côte à côte sur une ligne. */
  .editor__plat .plat-row { flex-direction: row; gap: 0.4rem; }
  .editor__plat .plat-row button { flex: 1 1 0; min-width: 0; padding: 0.5rem; }
  .editor__plat .plat-txt { display: none; }
  .editor__plat .plat-ico { display: inline-flex; }
  .editor__cadre .frames { gap: 6px; }
  /* Symbole à gauche, libellé à droite → boutons moins hauts. */
  .editor__cadre .frame-btn { width: 100%; flex-direction: row; justify-content: center; gap: 8px; padding: 6px 4px; }
  .editor__cadre .frame-grid { width: 22px; height: 22px; flex: none; }
  .editor__cadre .frame-label { font-size: 0.72rem; }
  /* Actions sur une seule ligne, collées en bas de l'écran. */
  .editor__actions {
    position: sticky; bottom: 0; z-index: 5; flex-wrap: nowrap;
    margin: 0.2rem -1rem -1rem; padding: 0.7rem 1rem calc(0.7rem + env(safe-area-inset-bottom));
    background: var(--bg); border-top: 1px solid var(--border);
  }
  .editor__actions button { white-space: nowrap; }
}

/* Aperçu façon publication Instagram */
.ig-post { background: #000; color: #f4f4f5; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
.ig-post__head { display: flex; align-items: center; gap: 10px; padding: 10px 12px; }
.ig-post__avatar { width: 34px; height: 34px; border-radius: 999px; overflow: hidden; flex: none; background: linear-gradient(95deg, var(--accent-2), var(--accent)); }
.ig-post__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ig-post__user { font-weight: 600; font-size: 0.88rem; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ig-post__media { position: relative; aspect-ratio: 3 / 4; background: #111; cursor: pointer; }
.ig-post__media img, .ig-post__media video { width: 100%; height: 100%; object-fit: cover; display: block; }
.ig-post__edit {
  position: absolute; left: 8px; bottom: 8px; z-index: 2;
  width: 30px; height: 30px; padding: 0; border-radius: 999px;
  background: rgba(0, 0, 0, 0.45); color: #fff;
}
.ig-post__edit:hover { background: rgba(0, 0, 0, 0.65); filter: none; }
.ig-post__empty { display: grid; place-items: center; height: 100%; color: var(--muted); font-size: 0.85rem; cursor: default; text-align: center; padding: 0 1rem; }
.ig-post__dots { position: absolute; bottom: 8px; left: 0; right: 0; display: flex; justify-content: center; gap: 5px; }
.ig-post__dots i { width: 6px; height: 6px; border-radius: 999px; background: rgba(255, 255, 255, 0.5); }
.ig-post__dots i.on { background: #3897f0; }
.ig-post__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.3);
  color: #fff;
  opacity: 0;
  transition: opacity 0.15s, background 0.15s;
}
.ig-post__nav--prev { left: 8px; }
.ig-post__nav--next { right: 8px; }
.ig-post__media:hover .ig-post__nav { opacity: 1; }
.ig-post__nav:hover { background: rgba(0, 0, 0, 0.55); filter: none; }
/* Sur écran tactile (pas de survol), on affiche les flèches en permanence. */
@media (hover: none) {
  .ig-post__nav { opacity: 1; background: rgba(0, 0, 0, 0.4); }
}
.ig-post__actions { display: flex; align-items: center; gap: 14px; padding: 10px 12px 4px; }
.ig-post__caption { padding: 4px 12px 12px; font-size: 0.85rem; line-height: 1.4; word-break: break-word; white-space: pre-wrap; }
.ig-post__caption b { font-weight: 600; margin-right: 5px; }

.cap-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.5rem; }
.cap-emoji { padding: 0.3rem 0.6rem; font-size: 0.82rem; }
.cap-emoji.on { border-color: var(--accent-2); color: var(--text); }
.pub-msg { color: var(--danger); font-size: 0.88rem; margin: 0; }
.auto-pub { display: flex; align-items: center; gap: 0.5rem; margin: 0.6rem 0 0; font-size: 0.88rem; cursor: pointer; }
.auto-pub input { width: auto; }
.auto-pub input:disabled + span { color: var(--muted); }
.cap-picker { margin-bottom: 0.6rem; }
.cap-picker :deep(.v3-emoji-picker) { width: 100%; }

.media-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(90px, 1fr)); gap: 8px; }
.media-thumb { position: relative; aspect-ratio: 1; border-radius: 8px; overflow: hidden; background: var(--surface-2); cursor: grab; }
.media-thumb:active { cursor: grabbing; }
.media-thumb img, .media-thumb video { width: 100%; height: 100%; object-fit: cover; }
.media-thumb__del { position: absolute; top: 4px; right: 4px; padding: 3px; background: rgba(0,0,0,0.7); border-radius: 6px; }
.media-add {
  display: grid; place-items: center; gap: 4px;
  aspect-ratio: 1; border: 1px dashed var(--border); border-radius: 8px;
  color: var(--muted); cursor: pointer; font-size: 0.8rem; margin: 0;
}
.media-add:hover { color: var(--text); border-color: var(--accent-2); }

/* Sélecteur de cadre puzzle */
.frames { display: flex; flex-wrap: wrap; gap: 8px; }
.frame-btn {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding: 8px; width: 64px;
  background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px;
  color: var(--muted); cursor: pointer;
}
.frame-btn.on { border-color: var(--accent-2); color: var(--text); }
.frame-grid { display: grid; gap: 2px; width: 34px; height: 34px; }
.frame-grid i { background: currentColor; border-radius: 1px; opacity: 0.55; }
.frame-btn.on .frame-grid i { opacity: 1; }
.frame-label { font-size: 0.74rem; }
/* Aperçu d'un ratio (formats Facebook) : rectangle au bon ratio, hauteur fixe, largeur dérivée. */
.format-box {
  display: block; height: 34px; width: auto;
  background: currentColor; border-radius: 2px; opacity: 0.55;
  align-self: center;
}
.frame-btn.on .format-box { opacity: 1; }
.fmt-btn { width: auto; min-width: 60px; justify-content: center; }
.fmt-custom { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; margin-top: 0.7rem; }
.fmt-input { width: 150px; }
.fmt-current { font-size: 0.8rem; }

/* Aperçu puzzle : visuel composé réparti sur le cadre, lignes de coupe */
.puzzle-prev__frame {
  position: relative;
  width: 100%; max-width: 340px;
  overflow: hidden; border-radius: 8px;
  background: var(--surface-2);
}
.puzzle-prev__img { width: 100%; height: 100%; object-fit: cover; display: block; }
.puzzle-prev__empty {
  position: absolute; inset: 0;
  display: grid; place-items: center;
  color: var(--muted); font-size: 0.85rem;
}
.puzzle-prev__cuts { position: absolute; inset: 0; display: grid; pointer-events: none; }
.puzzle-prev__cuts i { box-shadow: inset 0 0 0 1px rgba(127, 127, 127, 0.85); }
.puzzle-edit { display: inline-flex; align-items: center; gap: 6px; }

/* Overlay de publication */
.pub-overlay {
  position: fixed; inset: 0; z-index: 100;
  display: grid; place-items: center;
  background: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(2px);
}
.pub-overlay__box {
  display: flex; flex-direction: column; align-items: center; gap: 0.6rem;
  padding: 1.8rem 2.2rem; max-width: 360px; text-align: center;
  background: var(--surface); border-radius: 12px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.4);
}
.pub-overlay__title { margin: 0; font-weight: 600; }
.pub-overlay__step { margin: 0; color: var(--muted); font-size: 0.88rem; }
.pub-overlay__hint { margin: 0.2rem 0 0; color: var(--muted); font-size: 0.75rem; opacity: 0.8; }
.pub-spinner {
  width: 36px; height: 36px;
  border: 3px solid var(--surface-2);
  border-top-color: var(--accent, #6c8cff);
  border-radius: 50%;
  animation: pub-spin 0.8s linear infinite;
}
@keyframes pub-spin { to { transform: rotate(360deg); } }
</style>
