-- The old 'user' role was renamed to 'student'. Convert any leftover rows so
-- access checks only need the current role names.
UPDATE users SET role = 'student' WHERE role = 'user';
