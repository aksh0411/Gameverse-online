-- Apply once before deploying the personal library routes.
-- Keep existing play_later rows readable without rewriting user data.
BEGIN;
ALTER TABLE public.user_games
    DROP CONSTRAINT IF EXISTS user_games_status_check,
    ADD CONSTRAINT user_games_status_check CHECK (
        status IN ('playing', 'completed', 'backlog', 'dropped',
                   'play_later', 'not_started', 'wont_play')
    );
COMMIT;
