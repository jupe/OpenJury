begin;

-- Where the signed-in user's own entries placed in published competitions,
-- for "You placed 3rd" on competition cards. Disqualified entries are left
-- out, and so are groups the user has left.
create function public.get_my_competition_results()
returns table (
  competition_id uuid,
  rank integer,
  ranked_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select result.competition_id,
         min(result.rank)::integer,
         (select count(*)::integer
            from public.published_competition_results as other
            where other.competition_id = result.competition_id
              and not other.is_disqualified)
  from public.published_competition_results as result
  join public.entries as entry on entry.id = result.entry_id
  join public.competitions as competition on competition.id = result.competition_id
  join public.group_members as membership
    on membership.group_id = competition.group_id
   and membership.user_id = (select auth.uid())
  where coalesce(result.creator_id, entry.creator_id) = (select auth.uid())
    and competition.status = 'results_published'
    and not result.is_disqualified
  group by result.competition_id
$$;

revoke all on function public.get_my_competition_results()
  from public, anon, authenticated, service_role;
grant execute on function public.get_my_competition_results() to authenticated;

commit;
