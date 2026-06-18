// Cadres « puzzle » : un visuel réparti sur rows×cols publications.
// Partagé entre le sélecteur de PostEditor et l'éditeur d'image.
export interface Frame {
  rows: number;
  cols: number;
  label: string;
}

export const FRAMES: Frame[] = [
  { rows: 1, cols: 1, label: 'Simple' },
  { rows: 1, cols: 2, label: '1×2' },
  { rows: 1, cols: 3, label: '1×3' },
  { rows: 2, cols: 2, label: '2×2' },
  { rows: 2, cols: 3, label: '2×3' },
  { rows: 3, cols: 3, label: '3×3' },
];

/**
 * Parse un ratio personnalisé saisi par l'utilisateur : « L:H », « L/H » ou décimal
 * (« 1.5 »). Renvoie le ratio largeur/hauteur, ou null si invalide / hors bornes (0.1–10).
 */
export function parseRatio(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
  let r: number;
  if (m) {
    const w = parseFloat(m[1]);
    const h = parseFloat(m[2]);
    if (!h) return null;
    r = w / h;
  } else {
    r = parseFloat(s);
    if (Number.isNaN(r)) return null;
  }
  if (!(r > 0) || r < 0.1 || r > 10) return null;
  return r;
}
