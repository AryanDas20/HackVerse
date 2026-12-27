-- HackTheta v23.2: stable, keyset-paginated opportunity feed.
-- Safe to run more than once.
-- documents.created_at is immutable across document upserts, unlike source updatedAt fields.
CREATE INDEX IF NOT EXISTS documents_hackathons_public_created_idx
  ON public.documents ((data->>'visibility'), created_at DESC, doc_id ASC)
  WHERE collection_path = 'hackathons';
