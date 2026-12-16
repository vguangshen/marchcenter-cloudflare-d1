CREATE TABLE simulation_races (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    creator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    published_at INTEGER
);
CREATE TABLE simulation_modules (
    id TEXT PRIMARY KEY,
    race_id TEXT NOT NULL REFERENCES simulation_races(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    competition_id INTEGER REFERENCES competitions(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
    platform_sso_config_id INTEGER,
    platform_sso_method TEXT NOT NULL,
    card_binding TEXT NOT NULL,
    ready_at INTEGER,
    UNIQUE(race_id, position),
    UNIQUE(race_id, competition_id)
);
CREATE TABLE simulation_invites (
    race_id TEXT NOT NULL REFERENCES simulation_races(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted_at INTEGER,
    PRIMARY KEY(race_id, user_id)
);
CREATE INDEX simulation_inbox ON simulation_invites(user_id, race_id);
CREATE TABLE simulation_entries (
    module_id TEXT NOT NULL REFERENCES simulation_modules(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entered_at INTEGER NOT NULL,
    PRIMARY KEY(module_id, user_id)
);
