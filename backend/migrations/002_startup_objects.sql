-- Run once when provisioning a database with the catalog schema.
BEGIN;
CREATE TABLE IF NOT EXISTS public.login_attempts (
    id bigserial PRIMARY KEY,
    ip text NOT NULL,
    identifier text NOT NULL,
    attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON public.login_attempts (ip, attempted_at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ident_time ON public.login_attempts (identifier, attempted_at);

CREATE INDEX IF NOT EXISTS idx_games_play_status ON games(play_status);
CREATE INDEX IF NOT EXISTS idx_games_is_favorited ON games(is_favorited);
CREATE INDEX IF NOT EXISTS idx_games_is_bookmarked ON games(is_bookmarked);
CREATE INDEX IF NOT EXISTS idx_gamegenres_game_id ON gamegenres(game_id);
CREATE INDEX IF NOT EXISTS idx_gamegenres_genre_id ON gamegenres(genre_id);
CREATE INDEX IF NOT EXISTS idx_gameplatforms_game_id ON gameplatforms(game_id);
CREATE INDEX IF NOT EXISTS idx_gameplatforms_platform_id ON gameplatforms(platform_id);
CREATE INDEX IF NOT EXISTS idx_gamemodes_game_id ON gamemodesrelation(game_id);
CREATE INDEX IF NOT EXISTS idx_gamestory_game_id ON gamestory(game_id);
CREATE INDEX IF NOT EXISTS idx_systemreqs_game_id ON systemrequirements(game_id);
CREATE INDEX IF NOT EXISTS idx_user_games_game ON user_games(game_id);
COMMIT;
