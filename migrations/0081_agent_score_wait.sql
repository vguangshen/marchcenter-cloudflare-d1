-- Learned score waiting times (RFC 6298 style smoothed mean and deviation)
-- per task, per software platform and overall, and each card's wait state.
CREATE TABLE agent_score_wait_stats (
    scope TEXT PRIMARY KEY NOT NULL,
    srtt_ms REAL NOT NULL CHECK (srtt_ms >= 0),
    rttvar_ms REAL NOT NULL CHECK (rttvar_ms >= 0),
    samples INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

-- Epoch milliseconds: when the card was first seen grading, last checked on
-- the platform, when the next automatic check is due, and which learned
-- timings apply (platform and task, as the platform call used them).
ALTER TABLE user_agent_task_results ADD COLUMN scoring_started_at INTEGER;
ALTER TABLE user_agent_task_results ADD COLUMN last_checked_at INTEGER;
ALTER TABLE user_agent_task_results ADD COLUMN next_check_at INTEGER;
ALTER TABLE user_agent_task_results ADD COLUMN wait_key TEXT;
