-- The best completed score of the rounds a student has reset, kept per task
-- binding so a reset can show it next to the score of the round in progress.
CREATE TABLE user_agent_task_best_scores (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
    sso_config_id INTEGER NOT NULL,
    target_url TEXT NOT NULL,
    task_id TEXT,
    software_unique TEXT,
    best_score REAL NOT NULL CHECK (best_score BETWEEN 0 AND 100),
    PRIMARY KEY (user_id, competition_id)
);

CREATE INDEX idx_user_agent_task_best_scores_competition ON user_agent_task_best_scores (competition_id);
