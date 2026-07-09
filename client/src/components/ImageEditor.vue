<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import { X, RotateCw, RotateCcw, Crop, SlidersHorizontal, ImagePlus, Trash2, ZoomIn, InspectionPanel as FrameIcon, Smile, Film, Play, Pause, Volume2, VolumeX } from 'lucide-vue-next';
import { useAssetsStore } from '@/stores/assets';
import { FRAMES, parseRatio, type Frame } from '@/lib/frames';
import type { Asset, EditRecipe } from '@shared/types';

const assetsStore = useAssetsStore();

const props = defineProps<{
  src: string;
  defaultRatio?: number | null;
  recipe?: EditRecipe | null;
  uploadFn?: (file: File | Blob) => Promise<{ s3Key: string; url: string }>;
  /** Découpe « puzzle » : nombre initial de publications (délimitations cols×rows). */
  cols?: number;
  rows?: number;
  /** Affiche le sélecteur du nombre de publications (et adapte le ratio en conséquence). */
  framesEnabled?: boolean;
  /** Affiche le sélecteur de format/ratio (Facebook) — change le cadre dans l'éditeur. */
  formatsEnabled?: boolean;
  /** Autorise le remplacement du visuel par une vidéo (la publication devient une vidéo). */
  allowVideo?: boolean;
  /** Type du média édité : 'video' bascule en mode non-destructif (recette, pas de bake). */
  mediaType?: 'image' | 'video';
}>();
const isVideo = computed(() => props.mediaType === 'video');

// Délimitations des publications (null si pas de découpe puzzle).
const cuts = computed(() => (pzCols.value * pzRows.value > 1 ? { c: pzCols.value, r: pzRows.value } : null));
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save', payload: { blob: Blob; recipe: EditRecipe; cols: number; rows: number }): void;
  (e: 'video', file: File): void;
  (e: 'saveVideo', recipe: EditRecipe): void;
}>();

// Découpe « puzzle » : nombre de publications (modifiable ici si framesEnabled). 1×1 = pas de découpe.
const pzCols = ref(props.cols ?? 1);
const pzRows = ref(props.rows ?? 1);

// Formats Facebook : choix du ratio dans l'éditeur (largeur/hauteur).
const FORMAT_OPTIONS: { label: string; ratio: number }[] = [
  { label: '4:5', ratio: 4 / 5 },
  { label: '1:1', ratio: 1 },
  { label: '16:9', ratio: 16 / 9 },
  { label: '3:4', ratio: 3 / 4 },
];
const format = ref<number>(props.defaultRatio ?? 3 / 4);

// Ratio du cadre : nombre de publications (puzzle), format choisi (FB), ou prop figée.
const ratio = computed(() =>
  props.framesEnabled ? (3 * pzCols.value) / (4 * pzRows.value)
  : props.formatsEnabled ? format.value
  : (props.defaultRatio ?? 3 / 4),
);
const FRAME_MAX = 300; // plus grande dimension du cadre (référence logique — ne pas changer : casse les recettes)
const MARGIN = 22; // marge (contexte rogné visible) autour de la zone de publication 3:4
const STAGE_MAXW = 540; // largeur dispo pour l'aperçu (colonne gauche du layout en 2 colonnes)
const STAGE_MAXDISP = 2.4; // facteur d'agrandissement max de l'aperçu (sinon flou)
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

const original = new Image();
original.crossOrigin = 'anonymous';

const loaded = ref(false);
const loadError = ref(false);
const exporting = ref(false);
const tab = ref<'crop' | 'filters' | 'overlay' | 'emoji' | 'frame' | 'trim'>('crop');

const baseCanvas = ref<HTMLCanvasElement | null>(null);
const baseUrl = ref('');
const rotation = ref(0); // 0/90/180/270
// Couleur de fond visible quand le média ne remplit pas le cadre (dézoom < 1). '' = aucun (transparent).
const bgColor = ref('');

// Dimensions naturelles du média (canvas pivoté pour une image, dimensions natives pour une vidéo).
const mediaW = ref(0);
const mediaH = ref(0);
// Vidéo : élément + découpe (trim) non-destructive.
const videoEl = ref<HTMLVideoElement | null>(null);
const duration = ref(0);
const trimStart = ref(0);
const trimEnd = ref(0);

// Cadre fixe (coords logiques) + plan de travail = image entière + marge ; "disp" = mise à l'échelle d'affichage.
const fw = ref(0);
const fh = ref(0);
const baseScale = ref(1); // échelle "cover" du cadre à zoom 1
const zoom = ref(1);
const pan = ref({ x: 0, y: 0 });
const stageW = ref(0);
const stageH = ref(0);
const disp = ref(1);
const stagewrapRef = ref<HTMLElement | null>(null);
let stageResizeObs: ResizeObserver | null = null;
// Mobile : un tap dans l'aperçu replie le menu d'outils (pour agrandir l'aperçu). On distingue
// un vrai tap d'un glissement (repositionnement) via `dragged`.
const isMobileEditor = useMediaQuery('(max-width: 760px)');
const toolsCollapsed = ref(false);
let dragged = false;
const imgW = computed(() => mediaW.value * baseScale.value * zoom.value);
const imgH = computed(() => mediaH.value * baseScale.value * zoom.value);
const frameLeft = computed(() => (stageW.value - fw.value) / 2);
const frameTop = computed(() => (stageH.value - fh.value) / 2);

// Filtres / réglages
const adj = ref({ brightness: 100, contrast: 100, saturate: 100 });
const preset = ref<'none' | 'bw' | 'sepia' | 'vivid' | 'cool'>('none');
const filterString = computed(() => {
  let f = `brightness(${adj.value.brightness}%) contrast(${adj.value.contrast}%) saturate(${adj.value.saturate}%)`;
  if (preset.value === 'bw') f += ' grayscale(1)';
  else if (preset.value === 'sepia') f += ' sepia(0.65)';
  else if (preset.value === 'vivid') f += ' saturate(1.4) contrast(1.1)';
  else if (preset.value === 'cool') f += ' hue-rotate(-12deg) saturate(1.1)';
  return f;
});

// Surimpressions (coords logiques, relatives au cadre). Une image est dessinée au canvas
// (aplatie) ; une vidéo n'est jouée qu'en aperçu (jamais aplatie) et conservée dans la recette.
interface Overlay {
  id: number;
  kind: 'image' | 'video';
  s3Key: string;
  url: string;               // src d'affichage (object URL local ou présignée)
  img?: HTMLImageElement;    // élément canvas-safe (images uniquement)
  natW: number; natH: number; // dimensions naturelles (ratio au redimensionnement)
  x: number; y: number; w: number; h: number;
}
const overlays = ref<Overlay[]>([]);
const selectedOv = ref<number | null>(null);
let ovSeq = 0;

// Émojis posés sur l'image (coords logiques, relatives au cadre).
interface EmojiItem { id: number; char: string; x: number; y: number; size: number; }
const emojis = ref<EmojiItem[]>([]);
const selectedEmoji = ref<number | null>(null);
const emojiInput = ref('');
let emSeq = 0;
const EMOJI_PALETTE = ['😀', '😎', '🥳', '😍', '🤩', '🔥', '✨', '⭐', '❤️', '🎉', '🎸', '🎤', '🎶', '🥁', '🎹', '🍋', '🍹', '👏', '🙌', '💛'];

function addEmoji(char: string): void {
  const c = char.trim();
  if (!c) return;
  const size = fw.value * 0.22;
  const id = ++emSeq;
  emojis.value.push({ id, char: c, x: (fw.value - size) / 2, y: (fh.value - size) / 2, size });
  selectedEmoji.value = id;
}
function addEmojiFromInput(): void {
  // garde le 1er "caractère" émoji (gère les émojis multi-codepoints)
  const seg = [...emojiInput.value.trim()];
  if (seg.length) addEmoji(emojiInput.value.trim());
  emojiInput.value = '';
}
function emojiMove(e: PointerEvent, em: EmojiItem): void {
  e.stopPropagation();
  selectedEmoji.value = em.id;
  const x0 = em.x;
  const y0 = em.y;
  drag(e, (dx, dy) => {
    em.x = clamp(x0 + dx, -em.size * 0.8, fw.value - em.size * 0.2);
    em.y = clamp(y0 + dy, -em.size * 0.8, fh.value - em.size * 0.2);
  });
}
function emojiResize(e: PointerEvent, em: EmojiItem): void {
  e.stopPropagation();
  const s0 = em.size;
  drag(e, (dx) => { em.size = clamp(s0 + dx, 16, fw.value * 1.4); });
}
function removeEmoji(id: number): void {
  emojis.value = emojis.value.filter((x) => x.id !== id);
  if (selectedEmoji.value === id) selectedEmoji.value = null;
}

// Cadre plein-format (recouvre tout le 4:5).
const frameAsset = ref<{ img: HTMLImageElement; s3Key: string } | null>(null);

// Registre des object URLs (aperçus, overlays, images canvas) révoqués à la fermeture de
// l'éditeur — sinon chaque édition/overlay laisse un blob (souvent plusieurs Mo) en mémoire.
const objectUrls = new Set<string>();
function makeObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  objectUrls.add(url);
  return url;
}
onBeforeUnmount(() => {
  stageResizeObs?.disconnect();
  for (const u of objectUrls) URL.revokeObjectURL(u);
  objectUrls.clear();
});

// Charge une image destinée au canvas en contournant la pollution de cache CORS
// (les vignettes la chargent sans CORS) : fetch CORS frais -> blob -> object URL same-origin.
async function loadCorsImage(url: string): Promise<HTMLImageElement> {
  let src = url;
  if (!url.startsWith('blob:') && !url.startsWith('data:')) {
    const res = await fetch(url, { mode: 'cors', cache: 'reload' });
    if (!res.ok) throw new Error(`fetch ${res.status}`);
    src = makeObjectUrl(await res.blob());
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function applyFrame(asset: Asset): Promise<void> {
  if (!asset.url) return;
  try {
    const img = await loadCorsImage(asset.url);
    frameAsset.value = { img, s3Key: asset.s3Key };
  } catch { /* ignore */ }
}
function clearFrame(): void {
  frameAsset.value = null;
}

async function addSticker(asset: Asset): Promise<void> {
  if (!asset.url) return;
  try {
    const img = await loadCorsImage(asset.url);
    const w = fw.value * 0.4;
    const h = w * (img.naturalHeight / img.naturalWidth);
    const id = ++ovSeq;
    overlays.value.push({ id, kind: 'image', img, url: img.src, s3Key: asset.s3Key, natW: img.naturalWidth, natH: img.naturalHeight, x: (fw.value - w) / 2, y: (fh.value - h) / 2, w, h });
    selectedOv.value = id;
  } catch { /* ignore */ }
}

// Dimensions logiques du cadre depuis le ratio courant (plus grande dimension = FRAME_MAX).
function setFrameDims(): void {
  const r = ratio.value;
  if (r >= 1) { fw.value = FRAME_MAX; fh.value = FRAME_MAX / r; }
  else { fh.value = FRAME_MAX; fw.value = FRAME_MAX * r; }
}

// Change le nombre de publications (cadre puzzle) : recadre le plan de travail.
function changeCount(f: Frame): void {
  pzCols.value = f.cols;
  pzRows.value = f.rows;
  setFrameDims();
  if (isVideo.value) computeStage();
  else if (baseCanvas.value) bakeBase(); // recalcule l'échelle « cover » et le plan de travail
}

// Change le format/ratio (Facebook) : recadre le plan de travail comme un changement de cadre.
function changeFormat(r: number): void {
  format.value = r;
  setFrameDims();
  if (isVideo.value) computeStage();
  else if (baseCanvas.value) bakeBase();
}

// Ratio natif du média chargé (largeur/hauteur), ou 0 si pas encore connu.
const nativeRatio = computed(() => (mediaW.value && mediaH.value ? mediaW.value / mediaH.value : 0));
const isOriginalRatio = computed(() => !!nativeRatio.value && Math.abs(format.value - nativeRatio.value) < 0.005);
// « Original » : cale le cadre sur la taille native (aucun rognage).
function useOriginalRatio(): void {
  if (nativeRatio.value) changeFormat(nativeRatio.value);
}
// Ratio personnalisé saisi (« 3:2 », « 16/9 », « 1.5 »).
const customRatio = ref('');
function applyCustomRatio(): void {
  const r = parseRatio(customRatio.value);
  if (r) changeFormat(r);
}

onMounted(() => {
  assetsStore.fetchAll().catch(() => {});
  setFrameDims();
  // Re-ajuste l'aperçu quand son conteneur change de taille (rotation, barres du navigateur
  // mobile, ouverture/fermeture du panneau d'outils) pour qu'il reste visible en entier.
  if (typeof ResizeObserver !== 'undefined' && stagewrapRef.value) {
    stageResizeObs = new ResizeObserver(() => fitStage());
    stageResizeObs.observe(stagewrapRef.value);
  }
  if (props.recipe) rotation.value = props.recipe.rotation ?? 0;
  if (isVideo.value) return; // la vidéo se charge via la balise <video> (@loadedmetadata → setupVideo)
  original.onload = () => { loaded.value = true; bakeBase(); applyRecipe(); };
  original.onerror = () => { loadError.value = true; };
  original.src = props.src;
});

// Vidéo : récupère les dimensions natives et la durée, puis prépare le plan de travail.
function setupVideo(): void {
  const v = videoEl.value;
  if (!v || loaded.value) return; // une seule init (évite de redoubler les calques)
  mediaW.value = v.videoWidth;
  mediaH.value = v.videoHeight;
  duration.value = v.duration || 0;
  if (props.recipe?.trim) { trimStart.value = props.recipe.trim.start; trimEnd.value = props.recipe.trim.end; }
  else { trimStart.value = 0; trimEnd.value = duration.value; }
  computeStage();
  applyRecipe();
  loaded.value = true;
}
// Lecture / son / position courante (commandes de lecture pour faciliter la découpe).
const playing = ref(false);
const soundOn = ref(false);
const currentTime = ref(0);
// Boucle sur la fin de découpe (on peut scruber librement en arrière pour revoir).
function onVideoTime(): void {
  const v = videoEl.value;
  if (!v || !duration.value) return;
  currentTime.value = v.currentTime;
  if (v.currentTime >= trimEnd.value) v.currentTime = trimStart.value;
}
function togglePlay(): void {
  const v = videoEl.value;
  if (!v) return;
  if (v.paused) v.play().catch(() => {}); else v.pause();
}
function toggleSound(): void {
  soundOn.value = !soundOn.value;
  if (videoEl.value) videoEl.value.muted = !soundOn.value;
}
function onSeek(e: Event): void {
  const v = videoEl.value;
  const t = Number((e.target as HTMLInputElement).value);
  currentTime.value = t;
  if (v) v.currentTime = t;
}
const fmtTime = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Barre de découpe à deux poignées (début / fin) sur une même piste.
const trackEl = ref<HTMLElement | null>(null);
const startPct = computed(() => (duration.value ? (trimStart.value / duration.value) * 100 : 0));
const endPct = computed(() => (duration.value ? (trimEnd.value / duration.value) * 100 : 100));
function dragHandle(which: 'start' | 'end', e: PointerEvent): void {
  e.preventDefault();
  const track = trackEl.value;
  if (!track || !duration.value) return;
  const rect = track.getBoundingClientRect();
  const move = (ev: PointerEvent): void => {
    const t = clamp((ev.clientX - rect.left) / rect.width, 0, 1) * duration.value;
    if (which === 'start') {
      trimStart.value = Math.min(t, trimEnd.value - 0.2);
      if (videoEl.value) videoEl.value.currentTime = trimStart.value;
    } else {
      trimEnd.value = Math.max(t, trimStart.value + 0.2);
    }
  };
  const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// Restaure une recette d'édition existante (après bakeBase qui remet zoom/pan à zéro).
function applyRecipe(): void {
  const r = props.recipe;
  if (!r) return;
  zoom.value = r.zoom ?? 1;
  pan.value = { x: r.pan?.x ?? 0, y: r.pan?.y ?? 0 };
  bgColor.value = r.bg ?? '';
  adj.value = { ...adj.value, ...(r.adj ?? {}) };
  preset.value = r.preset ?? 'none';
  clampPan();
  overlays.value = [];
  for (const o of r.overlays ?? []) {
    if (!o.url) continue;
    if (o.mediaType === 'video') {
      // Vidéo posée : pas de chargement canvas, on rejoue l'URL telle quelle.
      overlays.value.push({ id: ++ovSeq, kind: 'video', url: o.url, s3Key: o.s3Key, natW: o.w, natH: o.h, x: o.x, y: o.y, w: o.w, h: o.h });
    } else {
      loadCorsImage(o.url)
        .then((img) => { overlays.value.push({ id: ++ovSeq, kind: 'image', img, url: img.src, s3Key: o.s3Key, natW: img.naturalWidth, natH: img.naturalHeight, x: o.x, y: o.y, w: o.w, h: o.h }); })
        .catch(() => {});
    }
  }
  emojis.value = (r.emojis ?? []).map((e) => ({ id: ++emSeq, char: e.char, x: e.x, y: e.y, size: e.size }));
  selectedEmoji.value = null;
  frameAsset.value = null;
  if (r.frame?.url) {
    loadCorsImage(r.frame.url).then((img) => { frameAsset.value = { img, s3Key: r.frame!.s3Key }; }).catch(() => {});
  }
}

// Plan de travail (échelle « cover », zoom/pan remis à zéro, dimensions d'affichage)
// à partir des dimensions du média (mediaW/mediaH) et du cadre (fw/fh).
function computeStage(): void {
  const cw = mediaW.value;
  const ch = mediaH.value;
  if (!cw || !ch) return;
  baseScale.value = Math.max(fw.value / cw, fh.value / ch); // cover du cadre
  zoom.value = 1;
  pan.value = { x: 0, y: 0 };
  // Plan de travail = zone de publication (ratio insta) + marge. Le média déborde et
  // est rogné par la zone ; on le repositionne par glissement.
  stageW.value = fw.value + MARGIN * 2;
  stageH.value = fh.value + MARGIN * 2;
  fitStage();
}

/**
 * Ajuste le facteur d'affichage (disp) pour que l'aperçu tienne ENTIER dans son conteneur.
 * On mesure la taille interne réelle de `.ie-stagewrap` : ainsi on tient compte du panneau
 * d'outils qui passe sous l'aperçu en mobile (sinon l'aperçu déborde et est rogné). Repli sur
 * la fenêtre tant que le conteneur n'est pas mesurable. N'altère ni le zoom ni le déplacement.
 */
function fitStage(): void {
  if (!stageW.value || !stageH.value) return;
  const el = stagewrapRef.value;
  let availW: number;
  let availH: number;
  if (el && el.clientHeight > 0) {
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const py = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    availW = Math.min(STAGE_MAXW, el.clientWidth - px);
    availH = el.clientHeight - py;
  } else {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 900;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    availW = Math.min(STAGE_MAXW, vw - 68);
    availH = vh * 0.92 - 96;
  }
  disp.value = Math.min(availW / stageW.value, availH / stageH.value, STAGE_MAXDISP);
}

function bakeBase(): void {
  const swap = rotation.value === 90 || rotation.value === 270;
  const nw = original.naturalWidth;
  const nh = original.naturalHeight;
  const cw = swap ? nh : nw;
  const ch = swap ? nw : nh;
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d')!;
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((rotation.value * Math.PI) / 180);
  ctx.drawImage(original, -nw / 2, -nh / 2);
  baseCanvas.value = c;
  baseUrl.value = c.toDataURL('image/png');
  mediaW.value = cw;
  mediaH.value = ch;
  computeStage();
}

function rotate(dir: 1 | -1): void {
  rotation.value = (rotation.value + dir * 90 + 360) % 360;
  overlays.value = [];
  selectedOv.value = null;
  bakeBase();
}

function clampPan(): void {
  // Amplitude = écart image/cadre, dans les deux sens : permet de repositionner
  // l'image qu'elle déborde du cadre (zoom > cover) OU qu'elle soit plus petite
  // que le cadre (dézoom « contain » sur fond) — on la garde dans les limites du cadre.
  const maxX = Math.abs(imgW.value - fw.value) / 2;
  const maxY = Math.abs(imgH.value - fh.value) / 2;
  pan.value = { x: clamp(pan.value.x, -maxX, maxX), y: clamp(pan.value.y, -maxY, maxY) };
}
watch(zoom, clampPan);

// --- Drag générique (delta écran -> delta logique via disp) ---
function drag(e: PointerEvent, onMove: (dx: number, dy: number) => void): void {
  e.preventDefault();
  const sx = e.clientX;
  const sy = e.clientY;
  dragged = false;
  const move = (ev: PointerEvent): void => {
    if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) dragged = true;
    onMove((ev.clientX - sx) / disp.value, (ev.clientY - sy) / disp.value);
  };
  const up = (): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// Début d'interaction dans l'aperçu : on repart d'un « pas de glissement ».
function onStageDown(): void {
  dragged = false;
}
// Tap dans l'aperçu (mobile) : replie/déplie le menu d'outils pour agrandir l'aperçu. On ignore
// les glissements (repositionnement) et les taps sur un calque (surimpression / émoji).
function onStageTap(e: MouseEvent): void {
  const wasDrag = dragged;
  dragged = false;
  if (!isMobileEditor.value || wasDrag) return;
  if ((e.target as HTMLElement).closest('.ie-ov, .ie-emoji')) return;
  toolsCollapsed.value = !toolsCollapsed.value;
}
// Clic dans le menu réduit : on le rouvre comme initialement (le contrôle cliqué agit quand même).
function onToolsClick(): void {
  if (toolsCollapsed.value) toolsCollapsed.value = false;
}

function onImageDown(e: PointerEvent): void {
  if (tab.value !== 'crop') { selectedOv.value = null; selectedEmoji.value = null; return; }
  const p0 = { ...pan.value };
  drag(e, (dx, dy) => { pan.value = { x: p0.x + dx, y: p0.y + dy }; clampPan(); });
}
function onWheel(e: WheelEvent): void {
  if (tab.value !== 'crop') return;
  e.preventDefault();
  zoom.value = clamp(zoom.value * (e.deltaY < 0 ? 1.08 : 0.92), 0.25, 5);
}

// --- Surimpression ---
async function onOverlayFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  // Upload (pour pouvoir ré-éditer plus tard) ; l'affichage utilise le blob local (canvas-safe).
  let s3Key = '';
  if (props.uploadFn) {
    try { s3Key = (await props.uploadFn(file)).s3Key; } catch { /* sans persistance si l'upload échoue */ }
  }
  const img = new Image();
  img.onload = () => {
    const w = fw.value * 0.4;
    const h = w * (img.naturalHeight / img.naturalWidth);
    const id = ++ovSeq;
    overlays.value.push({ id, kind: 'image', img, url: img.src, s3Key, natW: img.naturalWidth, natH: img.naturalHeight, x: (fw.value - w) / 2, y: (fh.value - h) / 2, w, h });
    selectedOv.value = id;
  };
  img.src = makeObjectUrl(file);
}

// Ajout d'une vidéo en surimpression : jouée en aperçu, déplaçable/redimensionnable comme une image.
// Non aplatie au canvas — conservée telle quelle dans la recette (aperçu non-destructif).
async function onOverlayVideoFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let s3Key = '';
  if (props.uploadFn) {
    try { s3Key = (await props.uploadFn(file)).s3Key; } catch { /* sans persistance si l'upload échoue */ }
  }
  const url = makeObjectUrl(file);
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  probe.onloadedmetadata = () => {
    const natW = probe.videoWidth || 16;
    const natH = probe.videoHeight || 9;
    const w = fw.value * 0.5;
    const h = w * (natH / natW);
    const id = ++ovSeq;
    overlays.value.push({ id, kind: 'video', url, s3Key, natW, natH, x: (fw.value - w) / 2, y: (fh.value - h) / 2, w, h });
    selectedOv.value = id;
  };
  probe.src = url;
}
function ovMove(e: PointerEvent, ov: Overlay): void {
  e.stopPropagation();
  selectedOv.value = ov.id;
  const x0 = ov.x;
  const y0 = ov.y;
  drag(e, (dx, dy) => {
    ov.x = clamp(x0 + dx, -ov.w * 0.8, fw.value - ov.w * 0.2);
    ov.y = clamp(y0 + dy, -ov.h * 0.8, fh.value - ov.h * 0.2);
  });
}
function ovResize(e: PointerEvent, ov: Overlay): void {
  e.stopPropagation();
  const w0 = ov.w;
  const ratio = ov.natH / ov.natW;
  drag(e, (dx) => {
    const nw = clamp(w0 + dx, 24, fw.value * 1.6);
    ov.w = nw;
    ov.h = nw * ratio;
  });
}
function removeOverlay(id: number): void {
  overlays.value = overlays.value.filter((o) => o.id !== id);
  if (selectedOv.value === id) selectedOv.value = null;
}

function resetAdjust(): void {
  adj.value = { brightness: 100, contrast: 100, saturate: 100 };
  preset.value = 'none';
}

// --- Vidéo : pas de bake, on enregistre une recette (recadrage normalisé + filtres + trim + calques) ---
function applyVideo(): void {
  const natPerDisp = 1 / (baseScale.value * zoom.value);
  const sw = fw.value * natPerDisp;
  const sh = fh.value * natPerDisp;
  const sx = mediaW.value / 2 + (-fw.value / 2 - pan.value.x) * natPerDisp;
  const sy = mediaH.value / 2 + (-fh.value / 2 - pan.value.y) * natPerDisp;
  const recipe: EditRecipe = {
    rotation: 0,
    zoom: zoom.value,
    pan: { ...pan.value },
    adj: { ...adj.value },
    preset: preset.value,
    overlays: overlays.value
      .filter((o) => o.s3Key)
      .map((o) => ({ s3Key: o.s3Key, url: o.url, mediaType: o.kind, x: o.x, y: o.y, w: o.w, h: o.h })),
    emojis: emojis.value.map((e) => ({ char: e.char, x: e.x, y: e.y, size: e.size })),
    frame: frameAsset.value ? { s3Key: frameAsset.value.s3Key, url: frameAsset.value.img.src } : null,
    bg: bgColor.value || null,
    crop: { x: sx / mediaW.value, y: sy / mediaH.value, w: sw / mediaW.value, h: sh / mediaH.value },
    trim: { start: trimStart.value, end: trimEnd.value || duration.value },
    ratio: ratio.value,
  };
  emit('saveVideo', recipe);
}

// --- Export : zone du cadre uniquement, pleine résolution ---
function apply(): void {
  if (isVideo.value) { applyVideo(); return; }
  const base = baseCanvas.value;
  if (!base) return;
  exporting.value = true;
  const natPerDisp = 1 / (baseScale.value * zoom.value);
  const sw = fw.value * natPerDisp;
  const sh = fh.value * natPerDisp;
  const sx = base.width / 2 + (-fw.value / 2 - pan.value.x) * natPerDisp;
  const sy = base.height / 2 + (-fh.value / 2 - pan.value.y) * natPerDisp;
  const outW = Math.max(1, Math.round(sw));
  const outH = Math.max(1, Math.round(sh));
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d')!;
  // Fond d'abord (visible là où l'image dézoomée ne couvre pas le cadre).
  if (bgColor.value) {
    ctx.fillStyle = bgColor.value;
    ctx.fillRect(0, 0, outW, outH);
  }
  ctx.filter = filterString.value;
  ctx.drawImage(base, sx, sy, sw, sh, 0, 0, outW, outH);
  ctx.filter = 'none';
  const so = outW / fw.value;
  for (const ov of overlays.value) {
    // Les vidéos posées ne sont pas aplaties (jouées en aperçu seulement).
    if (ov.kind !== 'image' || !ov.img) continue;
    ctx.drawImage(ov.img, ov.x * so, ov.y * so, ov.w * so, ov.h * so);
  }
  // Émojis.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const em of emojis.value) {
    ctx.font = `${em.size * so * 0.86}px sans-serif`;
    ctx.fillText(em.char, (em.x + em.size / 2) * so, (em.y + em.size / 2) * so);
  }
  // Cadre plein-format par-dessus tout.
  if (frameAsset.value) ctx.drawImage(frameAsset.value.img, 0, 0, outW, outH);
  out.toBlob(
    (blob) => {
      exporting.value = false;
      if (!blob) return;
      const recipe: EditRecipe = {
        rotation: rotation.value,
        zoom: zoom.value,
        pan: { ...pan.value },
        adj: { ...adj.value },
        preset: preset.value,
        overlays: overlays.value
          .filter((o) => o.s3Key)
          // url locale incluse pour la ré-édition dans la même session ; le server
          // la remplace par une URL présignée au rechargement.
          .map((o) => ({ s3Key: o.s3Key, url: o.url, mediaType: o.kind, x: o.x, y: o.y, w: o.w, h: o.h })),
        emojis: emojis.value.map((e) => ({ char: e.char, x: e.x, y: e.y, size: e.size })),
        frame: frameAsset.value ? { s3Key: frameAsset.value.s3Key, url: frameAsset.value.img.src } : null,
        bg: bgColor.value || null,
        ratio: ratio.value,
      };
      emit('save', { blob, recipe, cols: pzCols.value, rows: pzRows.value });
    },
    'image/jpeg',
    0.92,
  );
}
</script>

<template>
  <div class="ie-backdrop" @click.self="emit('close')">
    <div class="ie-modal" :class="{ 'ie--tools-collapsed': toolsCollapsed }">
      <div class="ie-head">
        <strong>{{ isVideo ? 'Éditer la vidéo' : "Modifier l'image" }}</strong>
        <button class="ie-icon" @click="emit('close')"><X :size="18" /></button>
      </div>

      <div class="ie-body">
      <div class="ie-stagewrap" ref="stagewrapRef" @pointerdown="onStageDown" @click="onStageTap">
        <p v-if="loadError" class="ie-msg">Impossible de charger le média.</p>
        <p v-else-if="!loaded && !isVideo" class="ie-msg">Chargement…</p>
        <div v-else class="ie-stagebox" :style="{ width: stageW * disp + 'px', height: stageH * disp + 'px' }">
          <div
            class="ie-stage"
            :style="{ width: stageW + 'px', height: stageH + 'px', transform: `scale(${disp})` }"
            @wheel="onWheel"
          >
            <!-- Fond du cadre (visible quand le média ne le remplit pas) -->
            <div
              v-if="bgColor"
              class="ie-bg"
              :style="{ left: frameLeft + 'px', top: frameTop + 'px', width: fw + 'px', height: fh + 'px', background: bgColor }"
            />
            <video
              v-if="isVideo"
              ref="videoEl"
              class="ie-img"
              :src="src"
              :muted="!soundOn"
              autoplay
              playsinline
              draggable="false"
              :class="{ grab: tab === 'crop' }"
              :style="{
                width: imgW + 'px',
                height: imgH + 'px',
                transform: `translate(${stageW / 2 + pan.x - imgW / 2}px, ${frameTop + fh / 2 + pan.y - imgH / 2}px)`,
                filter: filterString,
              }"
              @loadedmetadata="setupVideo"
              @timeupdate="onVideoTime"
              @play="playing = true"
              @pause="playing = false"
              @pointerdown="onImageDown"
            />
            <img
              v-else
              class="ie-img"
              :src="baseUrl"
              alt=""
              draggable="false"
              :class="{ grab: tab === 'crop' }"
              :style="{
                width: imgW + 'px',
                height: imgH + 'px',
                transform: `translate(${stageW / 2 + pan.x - imgW / 2}px, ${frameTop + fh / 2 + pan.y - imgH / 2}px)`,
                filter: filterString,
              }"
              @pointerdown="onImageDown"
            />

            <!-- Cadre clair (le reste de l'image est assombri) -->
            <div class="ie-mask" :style="{ left: frameLeft + 'px', top: frameTop + 'px', width: fw + 'px', height: fh + 'px' }" />

            <!-- Surimpressions -->
            <div
              v-for="ov in overlays"
              :key="ov.id"
              class="ie-ov"
              :class="{ sel: selectedOv === ov.id }"
              :style="{ left: frameLeft + ov.x + 'px', top: frameTop + ov.y + 'px', width: ov.w + 'px', height: ov.h + 'px' }"
              @pointerdown="ovMove($event, ov)"
            >
              <video v-if="ov.kind === 'video'" :src="ov.url" muted autoplay loop playsinline draggable="false" />
              <img v-else :src="ov.url" alt="" draggable="false" />
              <template v-if="selectedOv === ov.id">
                <button class="ie-ov__del" @pointerdown.stop @click.stop="removeOverlay(ov.id)"><Trash2 :size="13" /></button>
                <span class="ie-ov__resize" @pointerdown="ovResize($event, ov)" />
              </template>
            </div>

            <!-- Émojis -->
            <div
              v-for="em in emojis"
              :key="em.id"
              class="ie-emoji"
              :class="{ sel: selectedEmoji === em.id }"
              :style="{ left: frameLeft + em.x + 'px', top: frameTop + em.y + 'px', width: em.size + 'px', height: em.size + 'px', fontSize: em.size * 0.86 + 'px' }"
              @pointerdown="emojiMove($event, em)"
            >
              <span class="ie-emoji__char">{{ em.char }}</span>
              <template v-if="selectedEmoji === em.id">
                <button class="ie-ov__del" @pointerdown.stop @click.stop="removeEmoji(em.id)"><Trash2 :size="13" /></button>
                <span class="ie-ov__resize" @pointerdown="emojiResize($event, em)" />
              </template>
            </div>

            <!-- Cadre plein-format par-dessus -->
            <img
              v-if="frameAsset"
              class="ie-frameimg"
              :src="frameAsset.img.src"
              alt=""
              draggable="false"
              :style="{ left: frameLeft + 'px', top: frameTop + 'px', width: fw + 'px', height: fh + 'px' }"
            />

            <!-- Délimitations des publications (guide de découpe puzzle) -->
            <div
              v-if="cuts"
              class="ie-cuts"
              :style="{ left: frameLeft + 'px', top: frameTop + 'px', width: fw + 'px', height: fh + 'px', gridTemplateColumns: `repeat(${cuts.c}, 1fr)`, gridTemplateRows: `repeat(${cuts.r}, 1fr)` }"
            >
              <i v-for="n in cuts.c * cuts.r" :key="n" />
            </div>
          </div>
        </div>

        <!-- Commandes de lecture (vidéo) : play/pause, barre de lecture, son -->
        <div v-if="isVideo && loaded" class="ie-playbar">
          <button class="ie-icon" :title="playing ? 'Pause' : 'Lecture'" @click="togglePlay">
            <Pause v-if="playing" :size="18" /><Play v-else :size="18" />
          </button>
          <span class="ie-playbar__time">{{ fmtTime(currentTime) }}</span>
          <input class="ie-seek" type="range" min="0" :max="duration || 0" step="0.02" :value="currentTime" @input="onSeek" />
          <span class="ie-playbar__time">{{ fmtTime(duration) }}</span>
          <button class="ie-icon" :title="soundOn ? 'Couper le son' : 'Activer le son'" @click="toggleSound">
            <Volume2 v-if="soundOn" :size="18" /><VolumeX v-else :size="18" />
          </button>
        </div>
      </div>

      <div class="ie-side" @click="onToolsClick">
      <!-- Onglets (icônes seules, sur une ligne) -->
      <div class="ie-tabs">
        <button :class="{ on: tab === 'crop' }" title="Cadrer" aria-label="Cadrer" @click="tab = 'crop'"><Crop :size="17" /></button>
        <button :class="{ on: tab === 'filters' }" title="Filtres" aria-label="Filtres" @click="tab = 'filters'"><SlidersHorizontal :size="17" /></button>
        <button :class="{ on: tab === 'overlay' }" title="Image" aria-label="Image" @click="tab = 'overlay'"><ImagePlus :size="17" /></button>
        <button :class="{ on: tab === 'emoji' }" title="Emoji" aria-label="Emoji" @click="tab = 'emoji'"><Smile :size="17" /></button>
        <button :class="{ on: tab === 'frame' }" title="Cadre" aria-label="Cadre" @click="tab = 'frame'"><FrameIcon :size="17" /></button>
        <button v-if="isVideo" :class="{ on: tab === 'trim' }" title="Couper" aria-label="Couper" @click="tab = 'trim'"><Film :size="17" /></button>
      </div>

      <!-- Contrôles -->
      <div class="ie-controls">
        <template v-if="tab === 'crop'">
          <div v-if="framesEnabled" class="ie-group">
            <span class="ie-grouplabel">Publications</span>
            <div class="ie-row ie-frames">
              <button
                v-for="f in FRAMES"
                :key="f.label"
                class="ie-chip"
                :class="{ on: pzCols === f.cols && pzRows === f.rows }"
                @click="changeCount(f)"
              >{{ f.label }}</button>
            </div>
          </div>

          <div v-if="formatsEnabled" class="ie-group">
            <span class="ie-grouplabel">Format</span>
            <div class="ie-row ie-frames">
              <button
                v-for="f in FORMAT_OPTIONS"
                :key="f.label"
                class="ie-chip"
                :class="{ on: format === f.ratio }"
                @click="changeFormat(f.ratio)"
              >{{ f.label }}</button>
              <button class="ie-chip" :class="{ on: isOriginalRatio }" @click="useOriginalRatio">Original</button>
            </div>
            <div class="ie-row">
              <input
                class="ie-ratio"
                v-model="customRatio"
                placeholder="Ratio perso. (ex. 3:2)"
                @change="applyCustomRatio"
                @keyup.enter="applyCustomRatio"
              />
            </div>
          </div>

          <div v-if="!isVideo" class="ie-group">
            <span class="ie-grouplabel">Rotation</span>
            <div class="ie-row">
              <button class="ie-btn" @click="rotate(-1)"><RotateCcw :size="15" /> Gauche</button>
              <button class="ie-btn" @click="rotate(1)"><RotateCw :size="15" /> Droite</button>
            </div>
          </div>

          <div class="ie-group">
            <span class="ie-grouplabel">Zoom</span>
            <label class="ie-slider">
              <ZoomIn :size="15" />
              <input type="range" min="0.25" max="4" step="0.01" v-model.number="zoom" @input="clampPan" />
            </label>
          </div>

          <div class="ie-group">
            <span class="ie-grouplabel">Fond</span>
            <div class="ie-row">
              <button class="ie-chip" :class="{ on: !bgColor }" @click="bgColor = ''">Aucun</button>
              <label class="ie-bgswatch" :class="{ on: !!bgColor }" :style="{ background: bgColor || 'transparent' }">
                <input type="color" :value="bgColor || '#ffffff'" @input="bgColor = ($event.target as HTMLInputElement).value" />
              </label>
              <span class="ie-bgcolorlabel">Couleur du fond</span>
            </div>
          </div>

          <p class="ie-hint">Glisse pour repositionner · molette/curseur pour (dé)zoomer.</p>
        </template>

        <template v-else-if="tab === 'filters'">
          <div class="ie-group">
            <span class="ie-grouplabel">Réglages</span>
            <div class="ie-fsliders">
              <label class="ie-slider">Luminosité <input type="range" min="50" max="150" v-model.number="adj.brightness" /></label>
              <label class="ie-slider">Contraste <input type="range" min="50" max="150" v-model.number="adj.contrast" /></label>
              <label class="ie-slider">Saturation <input type="range" min="0" max="200" v-model.number="adj.saturate" /></label>
            </div>
          </div>
          <div class="ie-group">
            <span class="ie-grouplabel">Préréglages</span>
            <div class="ie-row">
              <button class="ie-chip" :class="{ on: preset === 'none' }" @click="preset = 'none'">Original</button>
              <button class="ie-chip" :class="{ on: preset === 'bw' }" @click="preset = 'bw'">N&amp;B</button>
              <button class="ie-chip" :class="{ on: preset === 'sepia' }" @click="preset = 'sepia'">Sépia</button>
              <button class="ie-chip" :class="{ on: preset === 'vivid' }" @click="preset = 'vivid'">Vif</button>
              <button class="ie-chip" :class="{ on: preset === 'cool' }" @click="preset = 'cool'">Froid</button>
              <span class="ie-sep" />
              <button class="ie-chip" @click="resetAdjust">Réinitialiser</button>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'overlay'">
          <div v-if="assetsStore.stickers.length" class="ie-group">
            <span class="ie-grouplabel">Bibliothèque</span>
            <div class="ie-lib">
              <button v-for="a in assetsStore.stickers" :key="a.id" class="ie-libitem" :title="a.name" @click="addSticker(a)">
                <img crossorigin="anonymous" :src="a.url" alt="" referrerpolicy="no-referrer" />
              </button>
            </div>
          </div>
          <div class="ie-group">
            <span class="ie-grouplabel">Ajouter</span>
            <label class="ie-btn ie-add">
              <input type="file" accept="image/*" hidden @change="onOverlayFile" />
              <ImagePlus :size="15" /> Ajouter une image
            </label>
            <label class="ie-btn ie-add">
              <input type="file" accept="video/mp4,video/quicktime,video/webm" hidden @change="onOverlayVideoFile" />
              <Film :size="15" /> Ajouter une vidéo
            </label>
          </div>
          <p class="ie-hint">Image ou vidéo posée par-dessus : glisse pour déplacer, le coin pour redimensionner. La vidéo est jouée en aperçu (non aplatie).</p>
        </template>

        <template v-else-if="tab === 'emoji'">
          <div class="ie-group">
            <span class="ie-grouplabel">Émojis</span>
            <div class="ie-emojipalette">
              <button v-for="e in EMOJI_PALETTE" :key="e" class="ie-emojibtn" @click="addEmoji(e)">{{ e }}</button>
            </div>
          </div>
          <div class="ie-group">
            <span class="ie-grouplabel">Personnalisé</span>
            <div class="ie-row">
              <input
                v-model="emojiInput"
                class="ie-emojiinput"
                placeholder="Coller / taper un émoji…"
                @keyup.enter="addEmojiFromInput"
              />
              <button class="ie-btn" @click="addEmojiFromInput">Ajouter</button>
            </div>
          </div>
          <p class="ie-hint">Clique un émoji pour l'ajouter, puis glisse-le et redimensionne-le (coin).</p>
        </template>

        <template v-else-if="tab === 'frame'">
          <div class="ie-group">
            <span class="ie-grouplabel">Cadres</span>
            <div class="ie-lib">
              <button class="ie-libitem ie-libitem--none" :class="{ on: !frameAsset }" @click="clearFrame">Aucun</button>
              <button
                v-for="a in assetsStore.frames"
                :key="a.id"
                class="ie-libitem"
                :class="{ on: frameAsset?.s3Key === a.s3Key }"
                :title="a.name"
                @click="applyFrame(a)"
              >
                <img crossorigin="anonymous" :src="a.url" alt="" referrerpolicy="no-referrer" />
              </button>
            </div>
          </div>
          <p v-if="!assetsStore.frames.length" class="ie-hint">Aucun cadre. Ajoute-en dans Réglages → Bibliothèque.</p>
        </template>

        <template v-else-if="tab === 'trim'">
          <span class="ie-grouplabel">Découpe</span>
          <div class="ie-trim">
            <span class="ie-trim__time">{{ fmtTime(trimStart) }}</span>
            <div ref="trackEl" class="ie-trim__track">
              <div class="ie-trim__range" :style="{ left: startPct + '%', right: (100 - endPct) + '%' }" />
              <span class="ie-trim__handle" :style="{ left: startPct + '%' }" @pointerdown="dragHandle('start', $event)" />
              <span class="ie-trim__handle" :style="{ left: endPct + '%' }" @pointerdown="dragHandle('end', $event)" />
            </div>
            <span class="ie-trim__time">{{ fmtTime(trimEnd) }}</span>
          </div>
          <p class="ie-hint">Durée gardée : {{ fmtTime(Math.max(0, trimEnd - trimStart)) }} sur {{ fmtTime(duration) }}.</p>
        </template>
      </div>

      <div class="ie-foot">
        <button class="btn-ghost" @click="emit('close')">Annuler</button>
        <div style="flex: 1" />
        <button class="btn-primary" :disabled="!loaded || exporting" @click="apply">
          {{ exporting ? 'Application…' : 'Appliquer' }}
        </button>
      </div>
      </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ie-backdrop {
  position: fixed; inset: 0; z-index: 100;
  background: rgba(0, 0, 0, 0.7);
  display: flex; align-items: center; justify-content: center;
  /* Zones sûres (encoche / barre d'accueil) pour que le modal reste entièrement atteignable. */
  padding: max(1rem, env(safe-area-inset-top)) max(0.6rem, env(safe-area-inset-right)) max(1rem, env(safe-area-inset-bottom)) max(0.6rem, env(safe-area-inset-left));
}
.ie-modal {
  background: var(--surface); border: 1px solid var(--border);
  /* 94dvh : suit la hauteur visible réelle du navigateur mobile (barres dynamiques). */
  border-radius: 16px; width: 880px; max-width: 100%; max-height: 94dvh;
  display: flex; flex-direction: column; overflow: hidden;
}
.ie-head { display: flex; align-items: center; justify-content: space-between; padding: 0.8rem 1rem; border-bottom: 1px solid var(--border); flex: none; }
.ie-icon { background: transparent; padding: 4px; }
/* Corps en deux colonnes : aperçu à gauche, menus à droite. */
.ie-body { display: flex; flex-direction: row; flex: 1 1 auto; min-height: 0; overflow: hidden; }
.ie-side { display: flex; flex-direction: column; width: 320px; flex: none; min-height: 0; border-left: 1px solid var(--border); }
/* Aperçu : remplit la colonne gauche, centré. */
.ie-stagewrap { display: grid; place-items: center; padding: 1.1rem; background: #0a0a0b; overflow: hidden; flex: 1 1 auto; min-width: 0; }
.ie-msg { color: var(--muted); }
/* Commandes de lecture vidéo sous l'aperçu. */
.ie-playbar { display: flex; align-items: center; gap: 0.5rem; width: min(100%, 360px); margin-top: 0.6rem; }
.ie-playbar__time { font-size: 0.72rem; color: var(--muted); min-width: 32px; text-align: center; font-variant-numeric: tabular-nums; }
.ie-seek { flex: 1; min-width: 0; height: 16px; }

.ie-stagebox { position: relative; overflow: hidden; background: #0a0a0b; border-radius: 6px; }
.ie-stage { position: absolute; top: 0; left: 0; transform-origin: top left; touch-action: none; user-select: none; }
.ie-bg { position: absolute; top: 0; left: 0; z-index: 0; }
.ie-img { position: absolute; top: 0; left: 0; display: block; will-change: transform; }
.ie-img.grab { cursor: grab; }
.ie-img.grab:active { cursor: grabbing; }
.ie-mask {
  position: absolute;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.55);
  outline: 1px solid rgba(255, 255, 255, 0.9);
  pointer-events: none;
  z-index: 1;
}

.ie-frameimg { position: absolute; z-index: 3; pointer-events: none; display: block; object-fit: fill; }

/* Délimitations des publications (guide de découpe puzzle) */
.ie-cuts { position: absolute; z-index: 4; display: grid; pointer-events: none; }
.ie-cuts i { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.92), inset 0 0 0 2px rgba(0, 0, 0, 0.25); }

.ie-lib { display: grid; grid-template-columns: repeat(auto-fill, minmax(64px, 1fr)); gap: 6px; max-height: 620px; overflow-y: auto; }
.ie-libitem {
  padding: 0;
  aspect-ratio: 1;
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface-2);
  border: 1.5px solid transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.72rem;
  color: var(--muted);
}
.ie-libitem.on { border-color: var(--accent-2); color: var(--text); }
.ie-libitem img { width: 100%; height: 100%; object-fit: contain; display: block; }

.ie-emoji {
  position: absolute;
  z-index: 2;
  cursor: grab;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  user-select: none;
  outline: 1px dashed transparent;
}
.ie-emoji.sel { outline-color: var(--accent-2); }
.ie-emoji.sel:active { cursor: grabbing; }
.ie-emoji__char { pointer-events: none; }

.ie-emojipalette { display: grid; grid-template-columns: repeat(auto-fill, minmax(40px, 1fr)); gap: 4px; max-height: 520px; overflow-y: auto; }
.ie-emojibtn { background: var(--surface-2); padding: 0; aspect-ratio: 1; font-size: 1.15rem; border-radius: 8px; }
.ie-emojiinput { flex: 1; min-width: 0; }

.ie-ov { position: absolute; cursor: grab; outline: 1px dashed transparent; z-index: 2; }
.ie-ov.sel { outline-color: var(--accent-2); }
.ie-ov img, .ie-ov video { width: 100%; height: 100%; display: block; pointer-events: none; object-fit: contain; }
.ie-ov__del { position: absolute; top: -10px; right: -10px; padding: 3px; background: var(--danger); border-radius: 999px; color: #fff; }
.ie-ov__resize { position: absolute; right: -7px; bottom: -7px; width: 14px; height: 14px; border-radius: 3px; background: var(--accent-2); cursor: nwse-resize; }

/* Onglets en icônes seules : tiennent sur une ligne, le titre de section rappelle l'onglet actif. */
.ie-tabs { display: flex; border-bottom: 1px solid var(--border); flex: none; }
.ie-tabs button { flex: 1; display: inline-flex; align-items: center; justify-content: center; background: transparent; border-radius: 0; padding: 0.6rem 0.3rem; color: var(--muted); }
.ie-tabs button.on { color: var(--text); box-shadow: inset 0 -2px 0 var(--accent-2); }

/* Seul le panneau de contrôles se réduit / défile quand la place manque → le footer
   et les autres barres restent toujours visibles. */
.ie-controls { padding: 0.9rem 1rem; display: flex; flex-direction: column; gap: 0.6rem; flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.ie-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
/* Bloc étiqueté dans les panneaux (ex: onglet Cadrer). */
.ie-group { display: flex; flex-direction: column; gap: 0.5rem; }
.ie-group + .ie-group { margin-top: 0.8rem; }
.ie-grouplabel { font-size: 0.74rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--muted); }
.ie-bgcolorlabel { font-size: 0.82rem; color: var(--muted); }
.ie-sep { width: 1px; height: 20px; background: var(--border); margin: 0 2px; }
.ie-btn { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; background: var(--surface-2); padding: 0.45rem 0.7rem; font-size: 0.85rem; }
.ie-add { display: flex; cursor: pointer; }
.ie-chip { background: var(--surface-2); padding: 0.35rem 0.7rem; font-size: 0.82rem; border: 1px solid transparent; }
.ie-chip.on { border-color: var(--accent-2); color: var(--text); }
.ie-ratio { width: 100%; padding: 0.35rem 0.6rem; font-size: 0.82rem; }
.ie-bgswatch { position: relative; width: 30px; height: 30px; border-radius: 8px; border: 1.5px solid var(--border); overflow: hidden; cursor: pointer; display: inline-block; flex: none; }
.ie-bgswatch.on { border-color: var(--accent-2); }
.ie-bgswatch input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.ie-slider { display: flex; align-items: center; gap: 0.6rem; font-size: 0.82rem; color: var(--muted); }
.ie-slider input { flex: 1; width: 100%; }
.ie-hint { font-size: 0.78rem; color: var(--muted); margin: 0; }

/* Filtres : barres très rapprochées */
.ie-fsliders { display: flex; flex-direction: column; gap: 0.5rem; }
.ie-fsliders .ie-slider { margin: 0; }
.ie-fsliders .ie-slider input[type="range"] { height: 16px; margin: 0; }

/* Découpe : une piste, deux poignées */
.ie-trim { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
.ie-trim__time { font-size: 0.74rem; color: var(--muted); min-width: 32px; text-align: center; }
.ie-trim__track { position: relative; flex: 1; height: 6px; background: var(--surface-2); border-radius: 999px; }
.ie-trim__range { position: absolute; top: 0; bottom: 0; background: var(--accent-2); border-radius: 999px; }
.ie-trim__handle {
  position: absolute; top: 50%; width: 16px; height: 16px;
  transform: translate(-50%, -50%);
  background: #fff; border: 2px solid var(--accent-2); border-radius: 999px;
  cursor: grab; touch-action: none;
}
.ie-trim__handle:active { cursor: grabbing; }
.ie-frames { gap: 5px; }
.ie-frames__label { font-size: 0.82rem; color: var(--muted); margin-right: 2px; }

.ie-foot { display: flex; align-items: center; gap: 0.6rem; padding: 0.8rem 1rem; border-top: 1px solid var(--border); flex: none; }

/* Écrans étroits : on repasse en colonne (aperçu au-dessus des menus). Le panneau
   d'outils est plafonné et défile en interne pour que l'aperçu garde de la place. */
@media (max-width: 760px) {
  /* Modal à hauteur pleine : l'aperçu (flex) peut grandir dans l'espace restant au lieu de rester
     à sa hauteur minimale, tout en restant entièrement visible au-dessus des outils. */
  .ie-modal { height: 94dvh; }
  .ie-body { flex-direction: column; }
  .ie-side { width: auto; border-left: none; border-top: 1px solid var(--border); max-height: 50dvh; transition: max-height 0.2s ease; }
  .ie-stagewrap { min-height: 200px; cursor: pointer; }
  /* Tap dans l'aperçu : menu réduit → l'aperçu s'agrandit (re-fit auto via ResizeObserver). */
  .ie--tools-collapsed .ie-side { max-height: 22dvh; }
}
</style>
