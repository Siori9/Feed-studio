-- Miroir Cellar de la photo de profil : comme les médias du feed, l'URL CDN
-- (profile_pic_url) d'Instagram/Facebook a une signature qui expire (avatar en 403).
-- On télécharge l'image dans Cellar et on sert une URL présignée stable à la place.
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS profile_pic_s3_key TEXT;
