-- When a class owner's access window for a card ends, a scheduled job deletes
-- that owner's class on the platform through the account-management API.
-- One row per owner and card remembers which end time was handled, so the
-- job runs once per window and again only if the window is extended and ends
-- later. Failed attempts are retried on later runs, up to a limit.
CREATE TABLE IF NOT EXISTS competition_expiry_cleanups (
    user_id INTEGER NOT NULL,
    competition_id INTEGER NOT NULL,
    lock_time TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('done', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(user_id, competition_id)
);
CREATE INDEX IF NOT EXISTS idx_competition_expiry_cleanups_competition ON competition_expiry_cleanups(competition_id);
