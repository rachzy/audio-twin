CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE TABLE IF NOT EXISTS cities (
  id          integer PRIMARY KEY,
  name        text NOT NULL,
  ascii_name  text NOT NULL,
  alt_names   text NOT NULL DEFAULT '',
  country     char(2) NOT NULL,
  population  integer NOT NULL DEFAULT 0,
  geog        geography(Point, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS cities_geog_idx ON cities USING gist (geog);
CREATE INDEX IF NOT EXISTS cities_ascii_trgm ON cities USING gin (lower(ascii_name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS cities_alt_trgm ON cities USING gin (lower(alt_names) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS cities_name_prefix ON cities (lower(name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS cities_ascii_prefix ON cities (lower(ascii_name) text_pattern_ops);

CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text UNIQUE NOT NULL,
  alias       text NOT NULL,
  contact     text,
  is_adult    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- kind = 'twin' (from the Spotify card) or 'me' (self-reported)
CREATE TABLE IF NOT EXISTS profiles (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('twin', 'me')),
  city_id         integer REFERENCES cities(id),
  age             smallint,
  star_sign       text,
  listens         text,
  joined_month    smallint,
  joined_year     smallint,
  artist_a        text,
  artist_b        text,
  genre           text,
  song            text,
  song_artist     text,
  play_threshold  integer,
  gifted_song     text,
  gifted_artist   text,
  gifted_plays    integer,
  PRIMARY KEY (user_id, kind)
);

-- ALTER TABLE locks the table even when the column exists, so only run it when needed.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'profiles' AND column_name = 'shared_artists') THEN
    ALTER TABLE profiles ADD COLUMN shared_artists integer;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'profiles' AND column_name = 'listening_age') THEN
    ALTER TABLE profiles ADD COLUMN listening_age text;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS users_created_idx ON users (created_at);

-- Candidate search looks up profiles by city. Checked first, because CREATE INDEX locks writes to the
-- table even when the index already exists.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'profiles' AND indexname = 'profiles_kind_city_idx') THEN
    CREATE INDEX profiles_kind_city_idx ON profiles (kind, city_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS rate_limits (
  key           text PRIMARY KEY,
  window_start  timestamptz NOT NULL,
  count         integer NOT NULL
);

CREATE TABLE IF NOT EXISTS confirmations (
  from_user   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_user, to_user)
);

-- campaign slug from the allowlist in src/lib/campaigns.ts, or 'direct' / 'other'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'campaign') THEN
    ALTER TABLE users ADD COLUMN campaign text NOT NULL DEFAULT 'direct';
  END IF;
END $$;

-- one row per mutually confirmed pair (user_a < user_b), so the pair is counted once
CREATE TABLE IF NOT EXISTS confirmed_pairs (
  user_a      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_a, user_b)
);

-- aggregate counters only: no user ids, URLs, tokens or answers
CREATE TABLE IF NOT EXISTS analytics_daily (
  day       date NOT NULL,
  event     text NOT NULL,
  campaign  text NOT NULL,
  count     integer NOT NULL,
  PRIMARY KEY (day, event, campaign)
);
