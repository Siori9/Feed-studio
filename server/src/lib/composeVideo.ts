import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { downloadBuffer, uploadBuffer } from './s3.js';
import type { EditRecipe } from '../../../shared/types.js';

// Référence de cadre identique au client (FramedVideo / renderOverlay) pour les coordonnées des calques.
const FRAME_MAX = 300;

// Composition vidéo « hybride » : le client a déjà rendu les calques STATIQUES (overlays image,
// émojis, cadre) en un PNG transparent plein-cadre. Ici, ffmpeg compose le rendu final :
//   fond + vidéo de base (recadrée/filtrée) + overlays vidéo + PNG statique, puis découpe + audio.
// Aucune dépendance navigateur (plus de MediaRecorder) — déterministe et publiable (MP4 H.264).

export type Preset = 'none' | 'bw' | 'sepia' | 'vivid' | 'cool';

export interface ComposeVideoOverlay {
  key: string;
  // Boîte en pixels de sortie ; la vidéo posée y est ajustée en « contain » (centrée).
  x: number; y: number; w: number; h: number;
}

export interface ComposeParams {
  baseKey: string;
  pngKey?: string | null;
  videoOverlays?: ComposeVideoOverlay[];
  ow: number; oh: number;
  bg: string; // '#RRGGBB'
  crop: { x: number; y: number; w: number; h: number };
  adj: { brightness: number; contrast: number; saturate: number };
  preset: Preset;
  trim?: { start: number; end: number } | null;
  /** Durée finale en secondes (trim ou durée de la base) : borne la sortie et les entrées bouclées. */
  durationSec: number;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('Binaire ffmpeg introuvable.'));
    const proc = spawn(ffmpegPath, args);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg a échoué (code ${code}): ${stderr.slice(-600)}`));
    });
  });
}

/** '#102030' → '0x102030' (format couleur ffmpeg). Repli noir si invalide. */
function ffColor(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex ?? '');
  return m ? `0x${m[1]}` : '0x000000';
}

/** Mappe les filtres CSS (brightness/contrast/saturate + preset) vers eq + filtres ffmpeg. */
function colorFilter(adj: ComposeParams['adj'], preset: Preset): string {
  let presetSat = 1;
  let presetCon = 1;
  let extra = '';
  if (preset === 'vivid') { presetSat = 1.4; presetCon = 1.1; }
  else if (preset === 'cool') { presetSat = 1.1; extra = ',hue=h=-12'; }
  else if (preset === 'sepia') extra = ',colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131';
  const brightness = (adj.brightness - 100) / 100; // additif (approx du multiplicatif CSS)
  const contrast = (adj.contrast / 100) * presetCon;
  const saturation = preset === 'bw' ? 0 : (adj.saturate / 100) * presetSat;
  return `eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}${extra}`;
}

/**
 * Construit les arguments ffmpeg à partir de chemins LOCAUX. Pur (testable sans S3).
 * `basePath` = vidéo d'origine, `pngPath` = calque statique (optionnel), `vovPaths` = overlays vidéo.
 */
export function buildComposeArgs(
  paths: { basePath: string; pngPath?: string | null; vovPaths: string[]; outPath: string },
  p: ComposeParams,
): string[] {
  const { ow, oh, crop } = p;
  const scaleW = Math.max(2, Math.round(ow / crop.w));
  const scaleH = Math.max(2, Math.round(oh / crop.h));
  const baseX = Math.round((-ow * crop.x) / crop.w);
  const baseY = Math.round((-oh * crop.y) / crop.h);
  const dur = Math.max(0.1, p.durationSec);

  const args = ['-y'];
  // Entrée 0 : vidéo de base. -ss (avant -i) cale au début de la découpe ; la durée finale est
  // bornée par -t en sortie (ce qui borne aussi le fond et les calques en boucle).
  if (p.trim && p.trim.start > 0) args.push('-ss', String(p.trim.start));
  args.push('-i', paths.basePath);
  let idx = 1;
  let pngIdx = -1;
  if (paths.pngPath) { args.push('-loop', '1', '-i', paths.pngPath); pngIdx = idx++; }
  const vov = p.videoOverlays ?? [];
  const vovIdx: number[] = [];
  for (const path of paths.vovPaths) { args.push('-stream_loop', '-1', '-i', path); vovIdx.push(idx++); }

  const fc: string[] = [];
  fc.push(`[0:v]scale=${scaleW}:${scaleH},${colorFilter(p.adj, p.preset)}[b]`);
  fc.push(`color=c=${ffColor(p.bg)}:s=${ow}x${oh}[bg]`);
  fc.push(`[bg][b]overlay=${baseX}:${baseY}[v0]`);
  let cur = 'v0';
  let n = 0;
  vovIdx.forEach((vi, i) => {
    const box = vov[i];
    const label = `vv${n++}`;
    fc.push(`[${vi}:v]scale=${Math.round(box.w)}:${Math.round(box.h)}:force_original_aspect_ratio=decrease[${label}]`);
    const next = `v${n}`;
    fc.push(`[${cur}][${label}]overlay=x=${Math.round(box.x)}+(${Math.round(box.w)}-w)/2:y=${Math.round(box.y)}+(${Math.round(box.h)}-h)/2[${next}]`);
    cur = next;
  });
  if (pngIdx >= 0) { fc.push(`[${cur}][${pngIdx}:v]overlay=0:0[vout]`); cur = 'vout'; }

  args.push('-filter_complex', fc.join(';'), '-map', `[${cur}]`, '-map', '0:a?');
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-c:a', 'aac', '-b:a', '128k',
    '-t', dur.toFixed(3), // borne la durée finale (entrées fond/calques en boucle = infinies)
  );
  args.push(paths.outPath);
  return args;
}

/**
 * Construit les paramètres de composition à partir d'une recette d'édition stockée (publication).
 * La géométrie (cadre, overlays vidéo) reprend exactement celle du client (renderOverlay).
 */
export function composeParamsFromRecipe(baseKey: string, recipe: EditRecipe, ratioArg = 3 / 4): ComposeParams {
  // Le ratio de la recette (formats Facebook) prime ; sinon l'argument (défaut 3:4 Instagram).
  const ratio = recipe.ratio && recipe.ratio > 0 ? recipe.ratio : ratioArg;
  const fw = ratio >= 1 ? FRAME_MAX : FRAME_MAX * ratio;
  const fh = ratio >= 1 ? FRAME_MAX / ratio : FRAME_MAX;
  let ow = ratio >= 1 ? Math.round(1080 * ratio) : 1080;
  let oh = ratio >= 1 ? 1080 : Math.round(1080 / ratio);
  ow -= ow % 2;
  oh -= oh % 2;
  const sx = ow / fw;
  const sy = oh / fh;
  const videoOverlays: ComposeVideoOverlay[] = (recipe.overlays ?? [])
    .filter((o) => o.mediaType === 'video' && o.s3Key)
    .map((o) => ({ key: o.s3Key, x: o.x * sx, y: o.y * sy, w: o.w * sx, h: o.h * sy }));
  // Durée de la vidéo cuite : bakeDurationSec s'il est fourni ET valide (> 0), sinon la fenêtre
  // de trim, sinon un repli d'1 s (cohérent avec publish.ts). Un 0 nullish ne doit pas passer,
  // sous peine d'une vidéo tronquée à 0,1 s.
  const trimDur = recipe.trim ? recipe.trim.end - recipe.trim.start : 0;
  const dur = recipe.bakeDurationSec && recipe.bakeDurationSec > 0
    ? recipe.bakeDurationSec
    : (trimDur > 0 ? trimDur : 1);
  return {
    baseKey,
    pngKey: recipe.bakePngKey ?? null,
    videoOverlays,
    ow, oh,
    bg: recipe.bg || '#000000',
    crop: recipe.crop ?? { x: 0, y: 0, w: 1, h: 1 },
    adj: recipe.adj ?? { brightness: 100, contrast: 100, saturate: 100 },
    preset: recipe.preset ?? 'none',
    trim: recipe.trim ?? null,
    durationSec: dur,
  };
}

/**
 * Extrait une image (JPEG) d'une vidéo S3 à l'instant `atSec`. Sert de couverture pour
 * Facebook (qui n'a pas d'équivalent au `thumb_offset` d'Instagram : il faut uploader l'image).
 */
export async function extractFrameJpeg(videoKey: string, atSec: number): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'fs-frame-'));
  try {
    const inPath = join(dir, `${randomUUID()}.video`);
    await writeFile(inPath, await downloadBuffer(videoKey));
    const outPath = join(dir, `${randomUUID()}.jpg`);
    await runFfmpeg(['-y', '-ss', Math.max(0, atSec).toFixed(3), '-i', inPath, '-frames:v', '1', '-q:v', '3', outPath]);
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Télécharge les médias, compose via ffmpeg, ré-uploade le MP4. Renvoie sa clé S3. */
export async function composeVideo(p: ComposeParams): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fs-compose-'));
  try {
    const basePath = join(dir, `${randomUUID()}.base`);
    await writeFile(basePath, await downloadBuffer(p.baseKey));

    let pngPath: string | null = null;
    if (p.pngKey) { pngPath = join(dir, `${randomUUID()}.png`); await writeFile(pngPath, await downloadBuffer(p.pngKey)); }

    const vovPaths: string[] = [];
    for (const vo of p.videoOverlays ?? []) {
      const vp = join(dir, `${randomUUID()}.vov`);
      await writeFile(vp, await downloadBuffer(vo.key));
      vovPaths.push(vp);
    }

    const outPath = join(dir, `${randomUUID()}.mp4`);
    await runFfmpeg(buildComposeArgs({ basePath, pngPath, vovPaths, outPath }, p));
    return await uploadBuffer(await readFile(outPath), 'video/mp4');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
