-- HackTheta v27: reliable public opportunity directory access for signed-in and signed-out users.
-- The previous v23.5 policy was granted to anon only. Authenticated users therefore
-- received an RLS denial when opening Explore while signed in.
begin;

grant select on table public.documents to anon, authenticated;

drop policy if exists "anonymous read public hackathons" on public.documents;
drop policy if exists "public read public hackathons" on public.documents;
create policy "public read public hackathons" on public.documents
for select to anon, authenticated
using (
  collection_path = 'hackathons'
  and coalesce(data->>'visibility', 'public') = 'public'
);

-- Supports the complete directory's stable chronological range reads.
create index if not exists documents_hackathons_public_v27_idx
  on public.documents (created_at desc nulls last, doc_id asc)
  where collection_path = 'hackathons'
    and coalesce(data->>'visibility', 'public') = 'public';

commit;
