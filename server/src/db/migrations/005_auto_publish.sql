-- Auto-publication par post : si activé, le scheduler publie réellement à
-- l'heure prévue (au lieu d'envoyer un simple rappel).
ALTER TABLE posts ADD COLUMN IF NOT EXISTS auto_publish boolean NOT NULL DEFAULT false;
