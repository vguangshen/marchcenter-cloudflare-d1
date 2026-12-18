-- A display override never changes the provider identity or the progress key.
ALTER TABLE competitions ADD COLUMN agent_display_platform_id INTEGER REFERENCES paas_v2_platforms(id) ON DELETE SET NULL;
