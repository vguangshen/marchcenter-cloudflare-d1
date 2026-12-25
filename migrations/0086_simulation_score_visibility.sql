-- 1 while the organiser keeps 成绩与排名 of this race from its players.
ALTER TABLE simulation_races ADD COLUMN scores_hidden INTEGER NOT NULL DEFAULT 0;
