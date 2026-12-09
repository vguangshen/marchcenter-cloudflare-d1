-- Backend errors and notable automatic actions, for the super administrator's
-- 日志管理 page. A problem that keeps happening is one open row whose count
-- grows; once marked handled, a new occurrence opens a fresh row.
CREATE TABLE IF NOT EXISTS system_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('error', 'warning', 'info')),
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT,
    status_code INTEGER,
    request_id TEXT,
    user_id INTEGER,
    username TEXT,
    competition_id INTEGER,
    occurrences INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TEXT,
    resolved_by TEXT
);
-- At most one open row per problem; repeats update it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_system_logs_open_fingerprint ON system_logs(fingerprint) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_system_logs_last_seen ON system_logs(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_system_logs_level_resolved ON system_logs(level, resolved_at);
CREATE INDEX IF NOT EXISTS idx_system_logs_category ON system_logs(category);
