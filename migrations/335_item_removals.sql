-- "Delete item" on Databases -> Item Descriptions (user, 23 Dec 2026), for duplicate and wrong entries. Nothing is
-- erased: the catalogue row stays, so saved BOQs, quotations, IPOs, DOs, stock and purchase records still find it.
-- The removal (who, when, why) is kept permanently and takes the item out of lists, search and pickers for new work.
CREATE TABLE inventory_item_removals (
 item_id text PRIMARY KEY,
 item_version integer NOT NULL,
 description text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason))>=5),
 removed_by uuid NOT NULL REFERENCES users(id),
 removed_at timestamptz NOT NULL DEFAULT now(),
 request_key uuid UNIQUE NOT NULL
);
CREATE TRIGGER immutable_inventory_item_removal BEFORE UPDATE OR DELETE ON inventory_item_removals FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();

-- Read this view for new work. inventory_catalogue_final_current keeps every item, for history and saved documents.
CREATE VIEW inventory_catalogue_in_use AS
 SELECT c.* FROM inventory_catalogue_final_current c
 WHERE NOT EXISTS(SELECT 1 FROM inventory_item_removals r WHERE r.item_id=c.item_id);

-- Price-list keys whose only Item IDs were removed: no longer offered for new quotations or purchases.
CREATE VIEW inventory_removed_rate_keys AS
 SELECT DISTINCT c.rate_key AS key FROM inventory_catalogue_final_current c JOIN inventory_item_removals r ON r.item_id=c.item_id
 WHERE c.rate_key IS NOT NULL AND NOT EXISTS(SELECT 1 FROM inventory_catalogue_in_use u WHERE u.rate_key=c.rate_key);
