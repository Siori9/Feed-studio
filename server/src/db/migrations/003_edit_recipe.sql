-- Édition non-destructive des visuels : on conserve l'image originale et la
-- "recette" d'édition (rotation, zoom, position, filtres, surimpressions) pour
-- pouvoir rouvrir et ré-ajuster plus tard. s3_key reste l'image aplatie (publiée).
ALTER TABLE post_media
  ADD COLUMN IF NOT EXISTS original_s3_key text,
  ADD COLUMN IF NOT EXISTS edit_recipe jsonb;
