-- HackTheta v24.4: faster ordered full-index range scans for Explore.
-- Safe to re-run. This is an index-only migration; no records are modified.
CREATE INDEX IF NOT EXISTS documents_hackathons_catalogue_order_v24_4_idx
  ON public.documents (created_at DESC, doc_id ASC)
  WHERE collection_path = 'hackathons';
