-- Platform classes still to delete because their owner's account was deleted.
-- The owner's name is kept here, since the account row is gone by then.
CREATE TABLE IF NOT EXISTS platform_class_deletions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    competition_id INTEGER NOT NULL,
    owner_user_id INTEGER,
    owner_username TEXT NOT NULL,
    owner_role TEXT,
    requested_by INTEGER,
    requested_by_username TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'held', 'running', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (competition_id, owner_username)
);
CREATE INDEX IF NOT EXISTS idx_platform_class_deletions_status ON platform_class_deletions(status, updated_at);

-- Who used an owner's class on a card, kept after that member is deleted,
-- moved to another class or given another role. The class is still found
-- when the owner's account is deleted or their access ends, and it is kept
-- while a member who moved to another class still has their account in it.
CREATE TABLE IF NOT EXISTS platform_class_usage (
    owner_user_id INTEGER NOT NULL,
    competition_id INTEGER NOT NULL,
    member_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (owner_user_id, competition_id, member_user_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_class_usage_competition ON platform_class_usage(competition_id);

-- The owner of the platform class an account was made in (the class name is
-- built from that owner's username). A student moved to another class keeps
-- using the same platform account, so this stays as it was when the account
-- was made; a class is not deleted while it holds a moved student's account.
-- Existing accounts are taken to be in their user's current class.
ALTER TABLE user_platform_account_status ADD COLUMN class_owner_username TEXT;
UPDATE user_platform_account_status SET class_owner_username = (
    SELECT COALESCE(teacher.username, member.username)
    FROM users member
    LEFT JOIN classes member_class ON member_class.id = member.class_id
    LEFT JOIN users teacher ON teacher.id = member_class.teacher_user_id
    WHERE member.id = user_platform_account_status.user_id
);
