CREATE TABLE private_attachment_cleanup (
    object_key TEXT PRIMARY KEY,
    generation TEXT NOT NULL,
    due_at INTEGER NOT NULL
);
CREATE INDEX idx_private_attachment_cleanup_due ON private_attachment_cleanup(due_at);
