-- HackTheta v25: ensure public opportunity browsing works for visitors and members,
-- and provide a smaller partial index for the public chronological catalogue scan.
-- Safe to apply more than once. This grants SELECT only; RLS still limits rows.
begin;

grant select on table public.documents to anon, authenticated;

create index if not exists documents_hackathons_public_catalogue_v25_idx
  on public.documents (created_at desc, doc_id asc)
  where collection_path = 'hackathons'
    and coalesce(data->>'visibility', 'public') = 'public';

drop policy if exists "anonymous read public hackathons" on public.documents;
create policy "anonymous read public hackathons"
on public.documents
for select to anon
using (
  collection_path = 'hackathons'
  and coalesce(data->>'visibility', 'public') = 'public'
);

drop policy if exists "authenticated read public hackathons" on public.documents;
create policy "authenticated read public hackathons"
on public.documents
for select to authenticated
using (
  collection_path = 'hackathons'
  and coalesce(data->>'visibility', 'public') = 'public'
);

commit;
