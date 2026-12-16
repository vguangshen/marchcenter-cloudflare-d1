-- NULL preserves the original product accounts for existing competitions.
ALTER TABLE competition_events ADD COLUMN platform_names TEXT;
ALTER TABLE simulation_modules ADD COLUMN platform_names TEXT;
ALTER TABLE simulation_invites ADD COLUMN platform_username TEXT;
