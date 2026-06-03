-- Schéma initial feed-studio.

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid()

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE social_accounts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform        TEXT NOT NULL CHECK (platform IN ('instagram', 'facebook')),
  external_id     TEXT NOT NULL,              -- ig_user_id ou page_id
  page_id         TEXT,                       -- Page FB liée (pour Instagram)
  username        TEXT,
  access_token    TEXT NOT NULL,              -- chiffré au repos (AES-256-GCM)
  token_expires_at TIMESTAMPTZ,
  connected_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);

CREATE TABLE posts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'published')),
  caption          TEXT NOT NULL DEFAULT '',
  scheduled_at     TIMESTAMPTZ,
  position         INTEGER NOT NULL DEFAULT 0,           -- ordre dans la grille
  targets          TEXT[] NOT NULL DEFAULT '{}',         -- {'instagram','facebook'}
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at     TIMESTAMPTZ,
  external_media_id TEXT,                                -- rempli en Phase 2
  reminder_sent_at TIMESTAMPTZ,                          -- anti-doublon des rappels
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX posts_status_scheduled_idx ON posts (status, scheduled_at);
CREATE INDEX posts_position_idx ON posts (position);

CREATE TABLE post_media (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id     UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  s3_key      TEXT NOT NULL,
  media_type  TEXT NOT NULL DEFAULT 'image' CHECK (media_type IN ('image', 'video')),
  order_index INTEGER NOT NULL DEFAULT 0,
  width       INTEGER,
  height      INTEGER
);

CREATE INDEX post_media_post_idx ON post_media (post_id, order_index);

CREATE TABLE published_cache (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL,                -- id du média côté Meta
  media_type    TEXT NOT NULL,
  media_url     TEXT NOT NULL,
  thumbnail_url TEXT,
  permalink     TEXT,
  caption       TEXT,
  posted_at     TIMESTAMPTZ NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, external_id)
);

CREATE INDEX published_cache_account_posted_idx ON published_cache (account_id, posted_at DESC);

CREATE TABLE push_subscriptions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT UNIQUE NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
