create table public.event_push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create index event_push_subscriptions_user_idx
  on public.event_push_subscriptions (user_id);

alter table public.event_push_subscriptions enable row level security;
revoke all on public.event_push_subscriptions from public, anon, authenticated;
grant select, delete on public.event_push_subscriptions to authenticated;
grant select, delete on public.event_push_subscriptions to service_role;

create policy "Approved members can read their own event push subscriptions"
  on public.event_push_subscriptions for select to authenticated
  using (user_id = auth.uid() and public.is_approved_member());

create policy "Members can remove their own event push subscriptions"
  on public.event_push_subscriptions for delete to authenticated
  using (user_id = auth.uid());

-- The event-update webhook needs old values to ignore non-content changes.
alter table public.tours replica identity full;

create function public.enable_event_push(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_approved_member() then
    raise exception 'Community-Freigabe erforderlich';
  end if;

  if p_endpoint is null
     or p_endpoint !~ '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])*notify[.]windows[.]net)(/|$)'
     or length(p_endpoint) > 2048
     or p_p256dh is null
     or length(p_p256dh) not between 1 and 256
     or p_auth is null
     or length(p_auth) not between 1 and 256 then
    raise exception 'Ungültiges Push-Abonnement';
  end if;

  insert into public.event_push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update
  set user_id = excluded.user_id,
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      created_at = now();
end;
$$;

revoke all on function public.enable_event_push(text, text, text) from public, anon;
grant execute on function public.enable_event_push(text, text, text) to authenticated;

notify pgrst, 'reload schema';
