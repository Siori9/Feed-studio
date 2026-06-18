// Rendu « hybride » de l'aplatissement vidéo : le client rend uniquement les calques STATIQUES
// (overlays image, émojis, cadre) en UN PNG transparent plein-cadre, via canvas.toBlob (fiable
// dans tous les navigateurs — aucun MediaRecorder). Le reste (vidéo de base recadrée/filtrée,
// fond, overlays vidéo, découpe, audio) est composé côté serveur par ffmpeg.
//
// La géométrie reste identique à FramedVideo / ImageEditor : cadre de référence FRAME_MAX = 300,
// coordonnées des calques en px logiques relatifs au cadre.
import type { EditRecipe } from '@shared/types';

const FRAME_MAX = 300;

function frameDims(ratio: number): { fw: number; fh: number } {
  return ratio >= 1
    ? { fw: FRAME_MAX, fh: FRAME_MAX / ratio }
    : { fw: FRAME_MAX * ratio, fh: FRAME_MAX };
}

// Dimensions de sortie : côté ~1080, paires (H.264 yuv420p exige des dimensions paires).
function outputDims(ratio: number): { ow: number; oh: number } {
  let ow: number;
  let oh: number;
  if (ratio >= 1) { oh = 1080; ow = Math.round(1080 * ratio); }
  else { ow = 1080; oh = Math.round(1080 / ratio); }
  return { ow: ow - (ow % 2), oh: oh - (oh % 2) };
}

async function fetchObjectUrl(url: string, urls: string[]): Promise<string> {
  if (url.startsWith('blob:') || url.startsWith('data:')) return url;
  const res = await fetch(url, { mode: 'cors', cache: 'reload' });
  if (!res.ok) throw new Error(`Téléchargement du média échoué (${res.status}).`);
  const obj = URL.createObjectURL(await res.blob());
  urls.push(obj);
  return obj;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Chargement image échoué.'));
    img.src = src;
  });
}

function loadVideoDuration(src: string): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => resolve(v.duration || 0);
    v.onerror = () => resolve(0);
    v.src = src;
  });
}

// object-fit: contain dans la boîte (x,y,w,h) — comme les calques de FramedVideo.
function drawContain(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number): void {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) { ctx.drawImage(img, x, y, w, h); return; }
  const scale = Math.min(w / nw, h / nh);
  const dw = nw * scale;
  const dh = nh * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export PNG échoué.'))), 'image/png');
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export JPEG échoué.'))), 'image/jpeg', 0.92);
  });
}

/**
 * Conforme une image au cadre (ratio) en remplissant tout le cadre (object-fit: cover) : l'image
 * couvre la sortie, les bords qui dépassent sont rognés et centrés — exactement comme l'aperçu.
 * Utilisé à l'enregistrement pour les images jamais passées par l'éditeur, afin que le fichier
 * publié corresponde au cadre 3:4 (et non à la forme brute, qu'Instagram letterboxerait).
 */
export async function renderCoverImage(src: string, ratio = 3 / 4): Promise<Blob> {
  const { ow, oh } = outputDims(ratio);
  const objectUrls: string[] = [];
  try {
    const img = await loadImage(await fetchObjectUrl(src, objectUrls));
    const canvas = document.createElement('canvas');
    canvas.width = ow;
    canvas.height = oh;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponible.');
    const nw = img.naturalWidth || ow;
    const nh = img.naturalHeight || oh;
    const scale = Math.max(ow / nw, oh / nh); // cover : remplit le cadre
    const dw = nw * scale;
    const dh = nh * scale;
    ctx.drawImage(img, (ow - dw) / 2, (oh - dh) / 2, dw, dh);
    return await canvasToJpeg(canvas);
  } finally {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
  }
}

/** Boîte (px de sortie) d'un overlay vidéo, à composer côté serveur. */
export interface VideoOverlayBox { key: string; x: number; y: number; w: number; h: number }

export interface OverlayLayer {
  /** Calque statique (overlays image + émojis + cadre) en PNG transparent, ou null si aucun. */
  pngBlob: Blob | null;
  videoOverlays: VideoOverlayBox[];
  ow: number;
  oh: number;
  durationSec: number;
}

/**
 * Rend les calques statiques en PNG et collecte les overlays vidéo (boîtes en px de sortie).
 * `src` = vidéo de base (sert à connaître la durée pour la composition serveur).
 */
export async function renderOverlayLayer(opts: { src: string; recipe: EditRecipe; ratio?: number }): Promise<OverlayLayer> {
  const ratio = opts.ratio ?? 3 / 4;
  const r = opts.recipe;
  const { fw, fh } = frameDims(ratio);
  const { ow, oh } = outputDims(ratio);
  const objectUrls: string[] = [];
  const sx = ow / fw; // px logiques → px de sortie
  const sy = oh / fh;

  const duration = await loadVideoDuration(opts.src);
  const durationSec = r.trim ? Math.max(0.1, r.trim.end - r.trim.start) : (duration || 0);

  const canvas = document.createElement('canvas');
  canvas.width = ow;
  canvas.height = oh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D indisponible.');

  const videoOverlays: VideoOverlayBox[] = [];
  let drewSomething = false;

  try {
    // Overlays : images dessinées dans le PNG ; vidéos collectées pour ffmpeg.
    for (const o of r.overlays ?? []) {
      const box = { x: o.x * sx, y: o.y * sy, w: o.w * sx, h: o.h * sy };
      if (o.mediaType === 'video') {
        if (o.s3Key) videoOverlays.push({ key: o.s3Key, ...box });
      } else if (o.url) {
        const img = await loadImage(await fetchObjectUrl(o.url, objectUrls));
        drawContain(ctx, img, box.x, box.y, box.w, box.h);
        drewSomething = true;
      }
    }

    // Émojis : texte centré dans sa boîte (police couleur native).
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const e of r.emojis ?? []) {
      ctx.font = `${(e.size * 0.86) * sx}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
      ctx.fillText(e.char, (e.x + e.size / 2) * sx, (e.y + e.size / 2) * sy);
      drewSomething = true;
    }

    // Cadre plein-format par-dessus.
    if (r.frame?.url) {
      const img = await loadImage(await fetchObjectUrl(r.frame.url, objectUrls));
      ctx.drawImage(img, 0, 0, ow, oh);
      drewSomething = true;
    }

    const pngBlob = drewSomething ? await canvasToPng(canvas) : null;
    return { pngBlob, videoOverlays, ow, oh, durationSec };
  } finally {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
  }
}
