-- Items added for quotations with a selling price (owner request, 10 December 2026).
-- A coordinator can add an Item ID with the customer selling price per unit (before sales tax), or with no
-- price yet ("price pending"), and use it straight away in a quotation. Pricing applies no markup to such an
-- item: the price entered is the price quoted. Every other rate-master item keeps its buying-cost basis.
-- Additive only: existing items default to 'cost' and no rate, BOQ or quotation version is changed.
ALTER TABLE item_master ADD COLUMN pricing_basis text NOT NULL DEFAULT 'cost' CHECK(pricing_basis IN ('cost','selling'));
