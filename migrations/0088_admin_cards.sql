-- Cards an administrator made for their own users. source_competition_id is the free-login card
-- whose platform it reuses. Neither is a foreign key: a deleted source keeps the card closed, and
-- a card made by a deleted administrator is still recognised as one.
ALTER TABLE competitions ADD COLUMN created_by INTEGER;
ALTER TABLE competitions ADD COLUMN source_competition_id INTEGER;
CREATE INDEX idx_competitions_created_by ON competitions(created_by);
