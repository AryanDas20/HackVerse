-- HackTheta v24: enable Supabase Realtime for the existing Firestore-compatible documents table.
-- Run after supabase-schema.sql. RLS remains the authority for row visibility.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'documents'
     ) then
    alter publication supabase_realtime add table public.documents;
  end if;
end
$$;

-- Helpful lookup index for the collection_path filter used by the browser listener.
create index if not exists documents_collection_updated_v24_idx
  on public.documents(collection_path, updated_at desc);
