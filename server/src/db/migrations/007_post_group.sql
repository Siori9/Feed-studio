-- Publications « puzzle » : un visuel réparti sur plusieurs posts (feed split-grid).
-- Chaque tranche reste un post normal (planifiable / publiable / rappel individuel),
-- mais partage un group_id avec ses sœurs et connaît sa place dans le cadre.
--   group_rows × group_cols = dimensions du cadre (ex. 2×2, 1×3, 3×3)
--   group_index            = position row-major dans le cadre (0 = haut-gauche)
-- NULL partout = publication standalone (comportement historique).
ALTER TABLE posts ADD COLUMN group_id    uuid;
ALTER TABLE posts ADD COLUMN group_rows  smallint;
ALTER TABLE posts ADD COLUMN group_cols  smallint;
ALTER TABLE posts ADD COLUMN group_index smallint;

CREATE INDEX posts_group_idx ON posts (group_id);
