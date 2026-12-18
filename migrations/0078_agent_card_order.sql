-- Manual display order is independent from the provider's task and score bindings.
ALTER TABLE competitions ADD COLUMN agent_sort_order INTEGER;
