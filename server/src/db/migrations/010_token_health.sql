-- Santé de la connexion Meta d'un compte : dernière erreur de jeton constatée (expiré, révoqué,
-- app supprimée…) lors d'une synchro ou d'une publication. NULL = connexion OK.
-- Effacée dès qu'un appel réussit ou qu'un nouveau jeton est collé.
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS token_error    TEXT;
ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS token_error_at TIMESTAMPTZ;
