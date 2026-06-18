<script setup lang="ts">
// Aperçu non-destructif d'un média avec sa recette d'édition complète, en miroir de
// l'éditeur (ImageEditor) : fond + recadrage normalisé + filtres + surimpressions
// (images ET vidéos posées) + émojis + cadre + découpe (trim).
//
// La base peut être une vidéo (recette rejouée intégralement) ou une image déjà aplatie
// (baseType='image') : dans ce cas seules les vidéos posées restent dynamiques, le reste
// (filtres, images, émojis, cadre) est déjà cuit dans l'image et n'est pas re-rendu.
//
// Coords des calques en px logiques relatifs au cadre fw×fh (référence FRAME_MAX=300,
// identique à l'éditeur) → converties en % ici.
import { computed, ref, watch, onMounted } from 'vue';
import { Volume2, VolumeX, Play, Pause } from 'lucide-vue-next';
import type { EditRecipe } from '@shared/types';

const FRAME_MAX = 300; // doit rester identique à ImageEditor

const props = withDefaults(defineProps<{
  src: string;
  recipe?: EditRecipe | null;
  ratio?: number; // largeur/hauteur du cadre
  baseType?: 'image' | 'video'; // type du média de base
  controls?: boolean; // affiche les boutons lecture / son (désactivé en vignette)
  autoplay?: boolean; // lecture auto (désactivée en vignette : image figée, plus léger)
}>(), { recipe: null, ratio: 3 / 4, baseType: 'video', controls: true, autoplay: true });

const isVideoBase = computed(() => props.baseType === 'video');

// Dimensions logiques du cadre (mêmes formules que l'éditeur).
const fw = computed(() => (props.ratio >= 1 ? FRAME_MAX : FRAME_MAX * props.ratio));
const fh = computed(() => (props.ratio >= 1 ? FRAME_MAX / props.ratio : FRAME_MAX));

const crop = computed(() => props.recipe?.crop ?? { x: 0, y: 0, w: 1, h: 1 });
const trim = computed(() => props.recipe?.trim ?? null);
const bg = computed(() => (isVideoBase.value ? (props.recipe?.bg || '#000') : 'transparent'));

const filter = computed(() => {
  const r = props.recipe;
  if (!r) return 'none';
  const a = r.adj ?? { brightness: 100, contrast: 100, saturate: 100 };
  let f = `brightness(${a.brightness}%) contrast(${a.contrast}%) saturate(${a.saturate}%)`;
  if (r.preset === 'bw') f += ' grayscale(1)';
  else if (r.preset === 'sepia') f += ' sepia(0.65)';
  else if (r.preset === 'vivid') f += ' saturate(1.4) contrast(1.1)';
  else if (r.preset === 'cool') f += ' hue-rotate(-12deg) saturate(1.1)';
  return f;
});

// Style de la base vidéo (recadrage + filtre). Pour une base image aplatie : simple cover.
const baseStyle = computed(() => {
  if (!isVideoBase.value) return {};
  const c = crop.value;
  return {
    width: 100 / c.w + '%',
    height: 100 / c.h + '%',
    left: (-c.x / c.w) * 100 + '%',
    top: (-c.y / c.h) * 100 + '%',
    filter: filter.value,
  };
});

// Calques en % du cadre. Sur base image (aplatie), seules les vidéos posées restent.
const overlays = computed(() =>
  (props.recipe?.overlays ?? [])
    .filter((o) => isVideoBase.value || o.mediaType === 'video')
    .map((o) => ({
      kind: o.mediaType === 'video' ? 'video' : 'image',
      url: o.url,
      style: { left: (o.x / fw.value) * 100 + '%', top: (o.y / fh.value) * 100 + '%', width: (o.w / fw.value) * 100 + '%', height: (o.h / fh.value) * 100 + '%' },
    })),
);
const emojis = computed(() => (!isVideoBase.value ? [] : (props.recipe?.emojis ?? []).map((e) => ({
  char: e.char,
  style: {
    left: (e.x / fw.value) * 100 + '%',
    top: (e.y / fh.value) * 100 + '%',
    width: (e.size / fw.value) * 100 + '%',
    height: (e.size / fh.value) * 100 + '%',
    fontSize: (e.size * 0.86 / fw.value) * 100 + 'cqw',
  },
}))));
const frameUrl = computed(() => (isVideoBase.value ? (props.recipe?.frame?.url ?? null) : null));

// Son (coupé par défaut pour autoriser l'autoplay ; activé sur clic = geste utilisateur).
const soundOn = ref(false);

// Lecture / pause de toutes les vidéos de la composition (base + posées).
const rootEl = ref<HTMLElement | null>(null);
const playing = ref(props.autoplay);
function togglePlay(): void {
  const vids = rootEl.value?.querySelectorAll('video');
  if (!vids) return;
  if (playing.value) { vids.forEach((v) => v.pause()); playing.value = false; }
  else { vids.forEach((v) => v.play().catch(() => {})); playing.value = true; }
}

// Lecture en boucle sur l'intervalle de découpe (base vidéo).
const videoEl = ref<HTMLVideoElement | null>(null);
function applyTrim(): void {
  const v = videoEl.value;
  const t = trim.value;
  if (!v || !t) return;
  if (v.currentTime < t.start || v.currentTime > t.end) v.currentTime = t.start;
}
// À la fin du chargement : applique la découpe, et en vignette (pas d'autoplay) cale sur une
// frame nette (début de découpe) pour éviter un cadre noir.
function onBaseMeta(): void {
  applyTrim();
  if (!props.autoplay && videoEl.value) videoEl.value.currentTime = trim.value?.start ?? 0.05;
}
// Idem pour une vidéo posée affichée en vignette figée.
function onOverlayMeta(e: Event): void {
  if (!props.autoplay) (e.target as HTMLVideoElement).currentTime = 0.05;
}
function onTimeUpdate(): void {
  const v = videoEl.value;
  const t = trim.value;
  if (!v || !t) return;
  if (v.currentTime >= t.end) v.currentTime = t.start;
}
onMounted(applyTrim);
watch(trim, applyTrim);
</script>

<template>
  <div ref="rootEl" class="fv" :style="{ aspectRatio: String(ratio), background: bg }">
    <video
      v-if="isVideoBase"
      ref="videoEl"
      class="fv__base"
      :src="src"
      :style="baseStyle"
      :muted="!soundOn"
      :autoplay="autoplay"
      playsinline
      :loop="!trim"
      preload="auto"
      @loadedmetadata="onBaseMeta"
      @timeupdate="onTimeUpdate"
      @play="playing = true"
      @pause="playing = false"
    />
    <img v-else class="fv__base fv__base--img" :src="src" alt="" crossorigin="anonymous" />
    <template v-for="(o, i) in overlays" :key="'o' + i">
      <video v-if="o.kind === 'video'" class="fv__ov" :src="o.url" :style="o.style" :muted="!soundOn || isVideoBase" :autoplay="autoplay" loop playsinline preload="auto" @loadedmetadata="onOverlayMeta" />
      <img v-else class="fv__ov" :src="o.url" :style="o.style" alt="" referrerpolicy="no-referrer" />
    </template>
    <span v-for="(e, i) in emojis" :key="'e' + i" class="fv__emoji" :style="e.style">{{ e.char }}</span>
    <img v-if="frameUrl" class="fv__frame" :src="frameUrl" alt="" referrerpolicy="no-referrer" />
    <template v-if="controls">
      <button class="fv__btn fv__btn--play" :title="playing ? 'Pause' : 'Lecture'" @click.stop="togglePlay">
        <Pause v-if="playing" :size="16" /><Play v-else :size="16" />
      </button>
      <button class="fv__btn fv__btn--sound" :title="soundOn ? 'Couper le son' : 'Activer le son'" @click.stop="soundOn = !soundOn">
        <Volume2 v-if="soundOn" :size="16" /><VolumeX v-else :size="16" />
      </button>
    </template>
  </div>
</template>

<style scoped>
.fv { position: relative; overflow: hidden; width: 100%; container-type: inline-size; }
.fv__base { position: absolute; object-fit: cover; display: block; }
.fv__base--img { inset: 0; width: 100%; height: 100%; }
.fv__ov { position: absolute; object-fit: contain; pointer-events: none; }
.fv__emoji { position: absolute; display: grid; place-items: center; line-height: 1; pointer-events: none; }
.fv__frame { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; pointer-events: none; }
.fv__btn {
  position: absolute; bottom: 8px; z-index: 5;
  display: grid; place-items: center; padding: 6px;
  background: rgba(0, 0, 0, 0.55); color: #fff; border: none; border-radius: 999px; cursor: pointer;
}
.fv__btn:hover { background: rgba(0, 0, 0, 0.75); }
.fv__btn--play { left: 50%; transform: translateX(-50%); }
.fv__btn--play:hover { transform: translateX(-50%); }
.fv__btn--sound { right: 8px; }
</style>
