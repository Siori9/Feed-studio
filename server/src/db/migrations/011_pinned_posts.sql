-- Publications épinglées en tête du profil Instagram (max 3). L'API Graph n'expose pas
-- l'épinglage : c'est l'utilisateur qui l'indique dans l'app, pour que l'aperçu du feed
-- reflète le vrai profil. pinned_at sert aussi d'ordre (le dernier épinglé passe en premier,
-- comme sur Instagram). Conservé par la synchro (l'upsert ne touche pas cette colonne).
ALTER TABLE published_cache ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
