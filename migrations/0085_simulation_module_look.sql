-- How a module's card looks on the race homepage: {"icon","tone","style"} as JSON.
-- NULL, or a missing key, keeps the original icon and colour for the module's position.
ALTER TABLE simulation_modules ADD COLUMN look TEXT;
