CREATE TABLE agent_display_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(trim(title)) BETWEEN 1 AND 50)
);
INSERT INTO agent_display_groups (id, title) VALUES (1, 'Other智能体');

-- Directory entries have no verified training binding and never act as SSO cards.
CREATE TABLE agent_directory (
    plug_flag TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    cover TEXT NOT NULL DEFAULT '',
    group_id INTEGER NOT NULL DEFAULT 1 REFERENCES agent_display_groups(id)
);
ALTER TABLE competitions ADD COLUMN agent_group_id INTEGER REFERENCES agent_display_groups(id);
