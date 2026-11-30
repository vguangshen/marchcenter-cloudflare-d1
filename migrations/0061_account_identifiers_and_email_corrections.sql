-- Preserve the spelling and IDs of existing external platform accounts.
-- Legacy duplicates can still sign in with their exact username.
ALTER TABLE users ADD COLUMN legacy_login_collision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_users_login_lookup ON users(username COLLATE NOCASE);
WITH cross_matches AS (
    SELECT a.id name_id, b.id email_id FROM users b JOIN users a
        ON a.username = b.email COLLATE NOCASE AND a.id <> b.id
)
UPDATE users SET legacy_login_collision = 1 WHERE username COLLATE NOCASE IN (
    SELECT username FROM users GROUP BY username COLLATE NOCASE HAVING count(*) > 1
) OR id IN (SELECT name_id FROM cross_matches UNION SELECT email_id FROM cross_matches);
CREATE UNIQUE INDEX idx_users_username_nocase ON users(username COLLATE NOCASE)
    WHERE legacy_login_collision = 0;

-- Each new login identifier must also be distinct from grandfathered names
-- and from other accounts' email addresses. Legacy flags round-trip in backups.
CREATE TRIGGER users_login_identity_insert BEFORE INSERT ON users
WHEN NEW.legacy_login_collision = 0 AND EXISTS (
    SELECT 1 FROM users u WHERE u.id <> NEW.id AND (
        u.username = NEW.username COLLATE NOCASE OR u.email = NEW.username COLLATE NOCASE
        OR u.username = NEW.email COLLATE NOCASE
    )
)
BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: users.login_identifier'); END;
CREATE TRIGGER users_login_identity_update BEFORE UPDATE OF username, email ON users
WHEN EXISTS (
    SELECT 1 FROM users u WHERE u.id <> OLD.id AND (
        (NEW.username IS NOT OLD.username AND
            (u.username = NEW.username COLLATE NOCASE OR u.email = NEW.username COLLATE NOCASE))
        OR (NEW.email IS NOT OLD.email AND u.username = NEW.email COLLATE NOCASE)
    )
)
BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: users.login_identifier'); END;

CREATE TABLE account_email_corrections (
    id TEXT PRIMARY KEY,
    actor_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    previous_email TEXT NOT NULL,
    corrected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_account_email_corrections_user ON account_email_corrections(user_id, corrected_at);
