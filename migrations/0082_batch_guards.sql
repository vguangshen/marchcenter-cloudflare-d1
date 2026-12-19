-- Batch guards: a D1 batch adds a row here only when an invariant it relies
-- on no longer holds. The named CHECK then fails and aborts the whole
-- transaction, so a check made before the batch cannot be outrun by another
-- writer. The table always stays empty.
CREATE TABLE batch_guards (
    reason TEXT,
    CONSTRAINT class_has_students CHECK (reason IS NOT 'class_has_students'),
    CONSTRAINT class_missing CHECK (reason IS NOT 'class_missing'),
    CONSTRAINT account_changed CHECK (reason IS NOT 'account_changed')
);
