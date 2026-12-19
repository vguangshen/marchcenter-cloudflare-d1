-- Display groups are agent boxes like software platforms: a short code shown
-- as the box watermark and a theme colour. They have no softwareUnique.
ALTER TABLE agent_display_groups ADD COLUMN code TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_display_groups ADD COLUMN theme TEXT NOT NULL DEFAULT 'violet';
UPDATE agent_display_groups SET theme = 'blue' WHERE id = 1;
