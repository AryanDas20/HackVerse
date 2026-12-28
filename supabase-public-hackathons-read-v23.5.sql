-- HackTheta v23.5: allow public visitors to browse only public hackathon listings.
-- The documents table remains protected by RLS; this does not grant public writes.
begin;

grant select on table public.documents to anon;

-- Supports fast chronological pagination without requiring a visibility equality
-- filter (legacy public rows may have no visibility key at all).
create index if not exists documents_hackathons_created_public_browse_idx
  on public.documents (created_at desc, doc_id asc)
  where collection_path = 'hackathons';

drop policy if exists "anonymous read public hackathons" on public.documents;
create policy "anonymous read public hackathons" on public.documents
for select to anon
using (
  collection_path = 'hackathons'
  and coalesce(data->>'visibility', 'public') = 'public'
);

commit;
