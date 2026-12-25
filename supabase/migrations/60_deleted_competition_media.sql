begin;

-- Deleting a competition or group removes its rows, but files can be removed
-- only through the Storage API. The scheduled dispatcher asks here for the
-- files whose competition no longer exists. Uploads require an existing
-- competition, so a missing one means that it was deleted. Names outside the
-- "<competition>/…" layout are left alone.
create function public.get_deleted_competition_media()
returns table (name text)
language sql stable security definer set search_path = '' as $$
  select object.name from storage.objects as object
    where object.bucket_id = 'competition-submissions'
      and object.name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/'
      and not exists (
        select 1 from public.competitions as competition
        -- The case keeps the cast from running on names of another form.
        where competition.id = case
          when object.name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/'
          then left(object.name, 36)::uuid end)
    order by object.name limit 1000;
$$;

revoke all on function public.get_deleted_competition_media()
  from public, anon, authenticated, service_role;
grant execute on function public.get_deleted_competition_media() to service_role;

commit;
