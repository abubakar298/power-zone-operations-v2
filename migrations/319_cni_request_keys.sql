-- C&I quotation saves become safe to repeat (1 December 2026).
-- Coordination pressed "Save & send for approval" several times because nothing showed the save had worked,
-- and each press made a new revision. The page now sends one request key per save attempt; a repeated
-- key returns the version already saved instead of making another. Additive only: older versions keep NULL.
ALTER TABLE cni_proposal_versions ADD COLUMN request_key uuid;
CREATE UNIQUE INDEX cni_proposal_versions_request_key_idx ON cni_proposal_versions(request_key) WHERE request_key IS NOT NULL;
