-- Super administrators may sign in as another account to troubleshoot it.
-- Every such session is recorded here; the session token carries the row id
-- and is only honoured while the row is open, unexpired and its administrator
-- is still an enabled super administrator.
CREATE TABLE IF NOT EXISTS impersonation_sessions (
    id TEXT PRIMARY KEY,
    admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ended_at INTEGER,
    end_reason TEXT,
    ip TEXT,
    user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_impersonation_sessions_admin ON impersonation_sessions (admin_user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_impersonation_sessions_target ON impersonation_sessions (target_user_id, started_at DESC);
