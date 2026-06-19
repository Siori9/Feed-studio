-- Bibliothèque réutilisable de cadres (plein-format) et stickers (images libres),
-- applicables sur n'importe quelle publication depuis l'éditeur d'image.
CREATE TABLE IF NOT EXISTS assets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('frame', 'sticker')),
  name        text NOT NULL DEFAULT '',
  s3_key      text NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS assets_kind_idx ON assets (kind, created_at DESC);
