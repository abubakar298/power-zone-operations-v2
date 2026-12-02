-- Temporary DO → proper DO (owner request, 2 December 2026).
-- Inventory sometimes sends material on a temporary outward document (TMP-OGP) before the proper DO,
-- and Operations then marks the site delivered. A temporary document records no site, so Inventory
-- links it to the site/IPO it covered. While that link is open and no proper DO has replaced it, the
-- delivered site stays pending for Material issuance; the first proper DO for the site replaces it.
-- The temporary document never posts stock, so the proper DO is the only warehouse OUT.
-- Additive only: no existing document, DO or board version is changed.
CREATE TABLE inventory_temporary_do_links (
 id uuid PRIMARY KEY,
 temporary_document_id uuid NOT NULL REFERENCES inventory_temporary_documents(id),
 ipo_id uuid NOT NULL REFERENCES internal_purchase_orders(id),
 source_kind text NOT NULL CHECK(source_kind IN ('store-boq','linked-ipo')),
 basis_id uuid NOT NULL,
 board_site_id text,
 request_key uuid NOT NULL UNIQUE,
 linked_by uuid NOT NULL REFERENCES users(id),
 linked_at timestamptz NOT NULL DEFAULT now(),
 unlinked_by uuid REFERENCES users(id),
 unlinked_at timestamptz,
 unlink_reason text CHECK(unlink_reason IS NULL OR length(unlink_reason) BETWEEN 3 AND 500),
 CHECK((unlinked_at IS NULL)=(unlinked_by IS NULL) AND (unlinked_at IS NULL)=(unlink_reason IS NULL))
);
-- One open link per temporary document and one open temporary DO per site/IPO.
CREATE UNIQUE INDEX inventory_temporary_do_link_document_open ON inventory_temporary_do_links(temporary_document_id) WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX inventory_temporary_do_link_ipo_open ON inventory_temporary_do_links(ipo_id) WHERE unlinked_at IS NULL;
-- The proper DO that replaced a temporary DO. Append-only. A replacement counts while its DO is
-- active; deleting an unsigned DO reopens the temporary DO for the next proper DO.
CREATE TABLE inventory_temporary_do_replacements (
 dispatch_id uuid PRIMARY KEY REFERENCES inventory_material_dispatches(id),
 link_id uuid NOT NULL REFERENCES inventory_temporary_do_links(id),
 temporary_document_id uuid NOT NULL REFERENCES inventory_temporary_documents(id),
 created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inventory_temporary_do_replacements_document ON inventory_temporary_do_replacements(temporary_document_id);
CREATE TRIGGER immutable_inventory_temporary_do_replacement BEFORE UPDATE OR DELETE ON inventory_temporary_do_replacements FOR EACH ROW EXECUTE FUNCTION prevent_master_version_mutation();
-- A link may only be closed once, and its identity never changes.
CREATE FUNCTION inventory_temporary_do_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Temporary DO links are retained for audit.'; END IF;
 IF OLD.unlinked_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.temporary_document_id<>OLD.temporary_document_id OR NEW.ipo_id<>OLD.ipo_id
  OR NEW.source_kind<>OLD.source_kind OR NEW.basis_id<>OLD.basis_id OR NEW.board_site_id IS DISTINCT FROM OLD.board_site_id
  OR NEW.request_key<>OLD.request_key OR NEW.linked_by<>OLD.linked_by OR NEW.linked_at<>OLD.linked_at
 THEN RAISE EXCEPTION 'Only an open temporary DO link can be closed, once.'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_inventory_temporary_do_link BEFORE UPDATE OR DELETE ON inventory_temporary_do_links FOR EACH ROW EXECUTE FUNCTION inventory_temporary_do_link_guard();
