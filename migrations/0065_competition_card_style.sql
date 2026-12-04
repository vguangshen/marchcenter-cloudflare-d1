-- The visual style of a competition card (毛玻璃, 实底, 渐变, 描边, 霓虹, 票券).
-- Existing cards keep the frosted glass look they always had.
ALTER TABLE competitions ADD COLUMN card_style TEXT NOT NULL DEFAULT 'glass';
