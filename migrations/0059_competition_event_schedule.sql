ALTER TABLE competition_events ADD COLUMN scheduled_start_at INTEGER;

CREATE INDEX idx_competition_events_history ON competition_events (created_at DESC, id DESC);
CREATE INDEX idx_competition_events_owner_history ON competition_events (created_by, created_at DESC, id DESC);
