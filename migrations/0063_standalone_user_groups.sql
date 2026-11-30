-- Standalone user groups: the super administrator can create a group that is
-- not tied to any administrator account. A teacher's class points at it.
CREATE TABLE IF NOT EXISTS user_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE classes ADD COLUMN group_id INTEGER REFERENCES user_groups(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_classes_group_id ON classes(group_id);
