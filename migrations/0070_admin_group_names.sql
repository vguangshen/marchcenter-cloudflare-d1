-- An administrator's user group can carry its own display name. When it is
-- NULL the group is shown as "<administrator username> 的组".
ALTER TABLE users ADD COLUMN group_name TEXT;
