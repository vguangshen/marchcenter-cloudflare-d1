-- Per-entry scores are stored in thousandths. A missing mark is never a zero.
ALTER TABLE simulation_modules ADD COLUMN score_kind TEXT NOT NULL DEFAULT 'train' CHECK(score_kind IN ('train','theory'));
ALTER TABLE simulation_modules ADD COLUMN full_score INTEGER NOT NULL DEFAULT 100 CHECK(full_score BETWEEN 1 AND 100000);
ALTER TABLE simulation_modules ADD COLUMN points INTEGER NOT NULL DEFAULT 100 CHECK(points BETWEEN 1 AND 10000);
ALTER TABLE simulation_entries ADD COLUMN score_milli INTEGER;
ALTER TABLE simulation_entries ADD COLUMN scored_at INTEGER;
ALTER TABLE simulation_entries ADD COLUMN checked_at INTEGER;
ALTER TABLE simulation_entries ADD COLUMN score_status TEXT NOT NULL DEFAULT 'pending';
CREATE INDEX simulation_scores_due ON simulation_entries(score_status, checked_at, module_id);
