-- Support des comptes "découverts" par @ (Business Discovery / scraping public),
-- en plus des comptes "connectés" (jeton propre).

ALTER TABLE social_accounts
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'connected' CHECK (kind IN ('connected', 'discovered'));

-- Les comptes découverts n'ont pas de jeton propre.
ALTER TABLE social_accounts ALTER COLUMN access_token DROP NOT NULL;

-- Métadonnées de profil (affichage).
ALTER TABLE social_accounts ADD COLUMN full_name        TEXT;
ALTER TABLE social_accounts ADD COLUMN profile_pic_url  TEXT;
ALTER TABLE social_accounts ADD COLUMN followers_count  INTEGER;
ALTER TABLE social_accounts ADD COLUMN media_count      INTEGER;
ALTER TABLE social_accounts ADD COLUMN biography        TEXT;
-- Source des données pour un compte découvert : 'business_discovery' | 'public'.
ALTER TABLE social_accounts ADD COLUMN source TEXT;
