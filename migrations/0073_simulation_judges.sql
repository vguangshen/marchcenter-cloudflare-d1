CREATE TABLE simulation_judges (
    id TEXT PRIMARY KEY,
    module_id TEXT NOT NULL REFERENCES simulation_modules(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    invited_at INTEGER NOT NULL,
    submitted_at INTEGER,
    marks TEXT CHECK (marks IS NULL OR json_valid(marks)),
    UNIQUE(module_id,user_id)
);
CREATE INDEX simulation_judge_inbox ON simulation_judges(user_id,submitted_at);
