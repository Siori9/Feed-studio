-- Lie chaque publication à un compte social précis (la « connexion » choisie).
-- Sans ça, la publication partait toujours sur le dernier compte connecté de la
-- plateforme (ORDER BY created_at DESC) — donc le mauvais compte dès qu'on en a
-- plusieurs (comptes de test). NULL = comportement historique (compte par défaut).
ALTER TABLE posts ADD COLUMN account_id uuid REFERENCES social_accounts(id) ON DELETE SET NULL;
