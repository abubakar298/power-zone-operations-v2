-- Items added for quotations carry a buying cost (owner request, 14 December 2026).
-- Replaces the selling-price entry of migration 323 for new items: a coordinator adding an Item ID for
-- quotations now enters the buying cost per unit (before sales tax), or none yet ("price pending"), and
-- quotations add the normal markup. Until Management classifies such an item, its default_category
-- decides the markup; the coordinator flow records 'other'. A Management classification always wins.
-- Items already saved with pricing_basis 'selling' keep it, and the price later entered for them is a
-- selling price (owner confirmation, 14 December 2026). Additive only: existing rows stay unchanged.
ALTER TABLE item_master ADD COLUMN default_category text CHECK(default_category IN ('solar','structure','earthing','bess','other'));
