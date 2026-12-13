ALTER TABLE competitions ADD COLUMN sso_check_state TEXT;
ALTER TABLE competitions ADD COLUMN sso_check_key TEXT;
ALTER TABLE competitions ADD COLUMN sso_check_note TEXT;
ALTER TABLE competitions ADD COLUMN sso_check_at DATETIME;
CREATE INDEX idx_competitions_sso_check ON competitions(sso_check_state, sso_check_at);
ALTER TABLE user_manual_teacher_credentials ADD COLUMN saved_original TEXT;
