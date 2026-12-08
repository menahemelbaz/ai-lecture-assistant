-- Sign-in sessions (step 3). The extension holds a random 32-byte token; only
-- its SHA-256 is stored here, so a database leak gives no usable tokens.

CREATE TABLE sessions (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash  bytea       NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL
);

-- Deleting a user's expired sessions at sign-in.
CREATE INDEX sessions_user_expires_idx ON sessions (user_id, expires_at);
