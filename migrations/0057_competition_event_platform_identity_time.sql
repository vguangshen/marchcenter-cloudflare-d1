-- Existing events keep the platform identities already provisioned from their IDs.
ALTER TABLE competition_events ADD COLUMN platform_identity_at INTEGER;
CREATE UNIQUE INDEX idx_competition_events_platform_identity_at ON competition_events (platform_identity_at);
