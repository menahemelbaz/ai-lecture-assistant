-- Users, daily usage counters, the monthly free-tier spend, and quiz sets.
-- No audio, transcripts, prompts or answers are stored anywhere.

CREATE TABLE users (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Google account subject ("sub" claim). 'dev' for the DEV_AUTH_TOKEN user
    -- until Google sign-in (step 3).
    google_sub  text        NOT NULL UNIQUE,
    email       text,
    plan        text        NOT NULL DEFAULT 'free',
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- One row per user per Israel calendar day (Asia/Jerusalem).
CREATE TABLE daily_usage (
    user_id       uuid          NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day           date          NOT NULL,
    audio_seconds numeric(12,3) NOT NULL DEFAULT 0 CHECK (audio_seconds >= 0),
    ai_actions    integer       NOT NULL DEFAULT 0 CHECK (ai_actions >= 0),
    est_cost_usd  numeric(14,8) NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);

-- Estimated OpenAI cost of all free-plan users together, per Israel calendar
-- month (`month` is the first day of the month).
CREATE TABLE monthly_spend (
    month              date          PRIMARY KEY CHECK (EXTRACT(DAY FROM month) = 1),
    free_tier_cost_usd numeric(14,8) NOT NULL DEFAULT 0
);

-- A quiz practice set: one AI action covers its topics call and up to 5
-- questions.
CREATE TABLE quiz_sets (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at     timestamptz NOT NULL DEFAULT now(),
    questions_used integer     NOT NULL DEFAULT 0 CHECK (questions_used >= 0)
);

CREATE INDEX quiz_sets_user_created_idx ON quiz_sets (user_id, created_at);
