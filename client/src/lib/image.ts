// Découpe d'un visuel déjà composé (au ratio du cadre) en tranches pour les
// publications « puzzle » (feed split-grid). La composition elle-même (cadrage,
// fond, filtres, surimpressions…) est faite en amont par ImageEditor ; ici on se
// contente de recadrer en « cover » sur le ratio exact (3·cols):(4·rows) — sans
// déformation — puis de découper en rows×cols tranches égales (ordre row-major).

const CELL_W = 1080; // largeur d'une tranche (px) — qualité proche du natif Instagram
const CELL_H = 1440; // hauteur d'une tranche (px), ratio 3:4

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Impossible de charger l'image à découper."));
    img.src = src;
  });
}

// Charge une image distante (URL présignée) sans polluer le canvas : fetch CORS -> blob -> object URL.
async function loadCorsImage(url: string): Promise<HTMLImageElement> {
  if (url.startsWith('blob:') || url.startsWith('data:')) return loadImage(url);
  const res = await fetch(url, { mode: 'cors', cache: 'reload' });
  if (!res.ok) throw new Error(`Téléchargement de la tranche échoué (${res.status}).`);
  const obj = URL.createObjectURL(await res.blob());
  try {
    return await loadImage(obj);
  } finally {
    URL.revokeObjectURL(obj);
  }
}

/**
 * Recolle les tranches d'un groupe « puzzle » en un seul visuel composé
 * (l'inverse de sliceImage), pour pouvoir le ré-éditer/re-découper.
 * `urls` en ordre row-major (index 0 = haut-gauche).
 */
export async function stitchSlices(urls: string[], rows: number, cols: number): Promise<Blob> {
  const fullW = CELL_W * cols;
  const fullH = CELL_H * rows;
  const full = document.createElement('canvas');
  full.width = fullW;
  full.height = fullH;
  const ctx = full.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible.');
  await Promise.all(
    urls.map(async (u, i) => {
      const img = await loadCorsImage(u);
      const r = Math.floor(i / cols);
      const c = i % cols;
      ctx.drawImage(img, c * CELL_W, r * CELL_H, CELL_W, CELL_H);
    }),
  );
  const blob = await new Promise<Blob | null>((res) => full.toBlob(res, 'image/jpeg', 0.95));
  if (!blob) throw new Error('Échec du recollage.');
  return blob;
}

/**
 * Découpe `file` en `rows`×`cols` tranches JPEG, renvoyées en ordre row-major
 * (index 0 = haut-gauche). Recadrage « cover » centré sur le ratio cible : pour
 * une image déjà au bon ratio (sortie de l'éditeur), c'est sans effet.
 */
export async function sliceImage(file: File | Blob, rows: number, cols: number): Promise<Blob[]> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const fullW = CELL_W * cols;
    const fullH = CELL_H * rows;
    const scale = Math.max(fullW / img.naturalWidth, fullH / img.naturalHeight);
    const drawW = img.naturalWidth * scale;
    const drawH = img.naturalHeight * scale;
    const offX = (fullW - drawW) / 2;
    const offY = (fullH - drawH) / 2;

    const full = document.createElement('canvas');
    full.width = fullW;
    full.height = fullH;
    const fctx = full.getContext('2d');
    if (!fctx) throw new Error('Canvas indisponible.');
    fctx.drawImage(img, offX, offY, drawW, drawH);

    const slices: Blob[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = document.createElement('canvas');
        cell.width = CELL_W;
        cell.height = CELL_H;
        const cctx = cell.getContext('2d');
        if (!cctx) throw new Error('Canvas indisponible.');
        cctx.drawImage(full, c * CELL_W, r * CELL_H, CELL_W, CELL_H, 0, 0, CELL_W, CELL_H);
        const blob = await new Promise<Blob | null>((res) => cell.toBlob(res, 'image/jpeg', 0.92));
        if (!blob) throw new Error('Échec de la découpe.');
        slices.push(blob);
      }
    }
    return slices;
  } finally {
    URL.revokeObjectURL(url);
  }
}
