-- Rollback for 20270104_signature_methods.sql
-- The signature images are kept; drawn and typed ones are relabelled 'uploaded'.
BEGIN;

UPDATE public.document_signature_requests
  SET signature_type = 'uploaded' WHERE signature_type IN ('drawn', 'typed');
ALTER TABLE public.document_signature_requests
  DROP CONSTRAINT IF EXISTS document_signature_requests_signature_type_check;
ALTER TABLE public.document_signature_requests
  ADD CONSTRAINT document_signature_requests_signature_type_check
  CHECK (signature_type IS NULL OR signature_type IN ('uploaded'));

COMMIT;
