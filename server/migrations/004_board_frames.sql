-- Board capture (2.1.0): a separate daily counter of board frames read from
-- lecture video (POST /v1/board). Not an AI action. Only the count is stored:
-- never the image or the text read from it.
--
-- Also kept for deleted accounts, so deleting the account and signing in
-- again the same Israel day does not reset it.

ALTER TABLE daily_usage
    ADD COLUMN board_frames integer NOT NULL DEFAULT 0 CHECK (board_frames >= 0);

ALTER TABLE deleted_account_usage
    ADD COLUMN board_frames integer NOT NULL DEFAULT 0 CHECK (board_frames >= 0);
