-- HackTheta v26: category-based, all-time builder leaderboard and supporting indexes.
-- Run after supabase-schema.sql and supabase-community-v13.sql.
-- Scoring weights match profile statistics, calculated from public contributions only:
-- builds 100, projects 60, posts 20, likes received 5, hackathons 50,
-- winner 100, finalist 50, and other recognition 25.

create or replace function public.get_hacktheta_leaderboard(
  p_category text default 'all',
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  leaderboard_rank bigint,
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  category_score bigint,
  total_points bigint,
  build_points bigint,
  community_points bigint,
  hackathon_points bigint,
  builds integer,
  projects integer,
  posts integer,
  likes_received integer,
  hackathons integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with visible_profiles as (
    select p.id, p.username, p.display_name, p.avatar_url
    from public.profiles p
    where coalesce(p.profile_visibility, case when p.is_private then 'private' else 'public' end) = 'public'
      and not coalesce(p.is_private, false)
  ),
  build_counts as (
    select d.owner_uid as user_id, count(*)::integer as build_count
    from public.documents d
    join visible_profiles vp on vp.id = d.owner_uid
    where d.collection_path = 'builderPosts'
      and coalesce(d.data->>'visibility', 'public') = 'public'
    group by d.owner_uid
  ),
  project_counts as (
    select d.owner_uid as user_id, count(*)::integer as project_count
    from public.documents d
    join visible_profiles vp on vp.id = d.owner_uid
    where d.collection_path = 'projects'
      and coalesce(d.data->>'visibility', 'public') = 'public'
    group by d.owner_uid
  ),
  public_community_counts as (
    select p.author_id as user_id,
      count(*)::integer as post_count,
      coalesce(sum(p.upvote_count), 0)::integer as like_count
    from public.posts p
    join visible_profiles vp on vp.id = p.author_id
    where p.visibility = 'public' and not p.is_deleted
    group by p.author_id
  ),
  legacy_vote_counts as (
    select post.owner_uid as user_id, count(*)::integer as vote_count
    from public.documents vote
    join public.documents post
      on post.collection_path = 'builderPosts'
     and post.doc_id = vote.data->>'postId'
     and coalesce(post.data->>'visibility', 'public') = 'public'
    join visible_profiles vp on vp.id = post.owner_uid
    where vote.collection_path = 'builderPostVotes'
    group by post.owner_uid
  ),
  history_counts as (
    select d.owner_uid as user_id,
      count(*)::integer as hackathon_count,
      count(*) filter (where coalesce(d.data->>'outcome','') ~* '(winner|1st place|first place)')::integer as winner_count,
      count(*) filter (where coalesce(d.data->>'outcome','') ~* '(runner.?up|finalist|2nd place|second place)')::integer as finalist_count,
      count(*) filter (where coalesce(d.data->>'outcome','') ~* '(top\s*10|special mention|honou?rable mention)')::integer as recognition_count
    from public.documents d
    join visible_profiles vp on vp.id = d.owner_uid
    where d.collection_path = 'hackathonHistory'
      and coalesce(d.data->>'visibility', 'public') = 'public'
    group by d.owner_uid
  ),
  scores as (
    select vp.id as user_id, vp.username, vp.display_name, vp.avatar_url,
      coalesce(b.build_count,0)::integer as builds,
      coalesce(pr.project_count,0)::integer as projects,
      coalesce(pc.post_count,0)::integer as posts,
      (coalesce(pc.like_count,0) + coalesce(lv.vote_count,0))::integer as likes_received,
      coalesce(h.hackathon_count,0)::integer as hackathons,
      (coalesce(b.build_count,0)*100 + coalesce(pr.project_count,0)*60)::bigint as build_points,
      (coalesce(pc.post_count,0)*20 + (coalesce(pc.like_count,0)+coalesce(lv.vote_count,0))*5)::bigint as community_points,
      (coalesce(h.hackathon_count,0)*50 + coalesce(h.winner_count,0)*100 + coalesce(h.finalist_count,0)*50 + coalesce(h.recognition_count,0)*25)::bigint as hackathon_points
    from visible_profiles vp
    left join build_counts b on b.user_id = vp.id
    left join project_counts pr on pr.user_id = vp.id
    left join public_community_counts pc on pc.user_id = vp.id
    left join legacy_vote_counts lv on lv.user_id = vp.id
    left join history_counts h on h.user_id = vp.id
  ),
  ranked as (
    select s.*, (s.build_points+s.community_points+s.hackathon_points)::bigint as total_points,
      case lower(coalesce(p_category,'all'))
        when 'builds' then s.build_points
        when 'community' then s.community_points
        when 'hackathons' then s.hackathon_points
        else (s.build_points+s.community_points+s.hackathon_points)::bigint
      end as selected_score
    from scores s
  ),
  ordered as (
    select row_number() over(order by selected_score desc, total_points desc, username asc) as rn, *
    from ranked
  )
  select rn, user_id, username, display_name, avatar_url, selected_score, total_points,
    build_points, community_points, hackathon_points, builds, projects, posts, likes_received, hackathons
  from ordered
  where rn > greatest(coalesce(p_offset,0),0)
  order by rn
  limit least(greatest(coalesce(p_limit,50),1),100);
$$;

revoke all on function public.get_hacktheta_leaderboard(text, integer, integer) from public;
grant execute on function public.get_hacktheta_leaderboard(text, integer, integer) to anon, authenticated;
