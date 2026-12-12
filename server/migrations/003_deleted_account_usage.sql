-- Today's usage of deleted accounts (step 5). Deleting an account and signing
-- in again must not reset the daily quota, so on deletion the day's
-- consumption is kept here, keyed only by the SHA-256 of the Google account
-- subject: no email, no users.id. The row is moved back into daily_usage when
-- the same Google account signs in again that day; rows of past Israel days
-- are deleted on the next account deletion or sign-in.

CREATE TABLE deleted_account_usage (
    google_sub_hash bytea         NOT NULL CHECK (octet_length(google_sub_hash) = 32),
    day             date          NOT NULL,
    audio_seconds   numeric(12,3) NOT NULL DEFAULT 0 CHECK (audio_seconds >= 0),
    ai_actions      integer       NOT NULL DEFAULT 0 CHECK (ai_actions >= 0),
    PRIMARY KEY (google_sub_hash, day)
);

-- Deleting the rows of past days.
CREATE INDEX deleted_account_usage_day_idx ON deleted_account_usage (day);
