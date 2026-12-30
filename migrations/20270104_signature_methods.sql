-- ==================================================
-- Signatures can be drawn or typed, not only uploaded
-- Date: 2027-01-04
-- Requires: 20260614_document_signatures.sql
-- Safe to re-run. Deploy with the matching app build.
-- ==================================================

BEGIN;

ALTER TABLE public.document_signature_requests
  DROP CONSTRAINT IF EXISTS document_signature_requests_signature_type_check;
ALTER TABLE public.document_signature_requests
  ADD CONSTRAINT document_signature_requests_signature_type_check
  CHECK (signature_type IS NULL OR signature_type IN ('uploaded', 'drawn', 'typed'));

COMMIT;
