-- Miroir Cellar des médias du feed réel : les URLs CDN Instagram/Facebook ont une
-- signature qui expire (l'image renvoie 403 au bout d'un moment). On télécharge donc
-- l'image une fois dans Cellar et on sert une URL présignée stable à la place.
-- Le contenu d'un média publié ne change pas : la clé est calculée une fois puis réutilisée.
ALTER TABLE published_cache ADD COLUMN IF NOT EXISTS media_s3_key TEXT;
ALTER TABLE published_cache ADD COLUMN IF NOT EXISTS thumb_s3_key TEXT;
