ALTER TABLE competition_events ADD COLUMN student_account_scope TEXT;
ALTER TABLE competition_event_teachers ADD COLUMN platform_student_name TEXT;
ALTER TABLE competition_event_teachers ADD COLUMN platform_student_key TEXT;

CREATE INDEX idx_competition_event_student_account
    ON competition_event_teachers (platform_student_key, event_id);
