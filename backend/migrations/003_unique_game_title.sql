-- Keep punctuation and edition names distinct. The index also covers concurrent saves.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE UNIQUE INDEX IF NOT EXISTS games_normalized_title_key
ON public.games (lower(btrim(regexp_replace(game_name, '[[:space:]]+', ' ', 'g'))));
COMMIT;
