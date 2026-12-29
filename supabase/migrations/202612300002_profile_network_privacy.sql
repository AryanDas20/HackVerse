-- HackTheta v24: user-controlled public follower/following count visibility.
-- Run after supabase-community-v13.sql. The API validates ownership before updates.
alter table public.profiles
  add column if not exists show_network_counts boolean not null default true;

comment on column public.profiles.show_network_counts is
  'When false, public profile pages and profile-tab API calls hide follower/following counts and lists.';
