-- ============================================================================
--  Palimpsest / data-collector-api
--  0001_init_consent_and_activity.sql
--
--  Creates the consent audit trail and the activity log consumed by the
--  AI training pipeline on the virtual server.
--
--  Design notes
--  ------------
--  * Both tables are append-only from the API's point of view: rows are
--    written with the service role and never mutated by clients.
--  * Row Level Security is enabled with policies scoped `TO service_role`
--    only, so `anon` / `authenticated` JWT holders can read or write
--    nothing at all. Grants are revoked explicitly as defence in depth
--    (RLS alone still allows table *metadata* to be enumerated).
--  * The composite index `(user_id, occurred_at DESC)` is exactly the
--    access path of the training query:
--        select * from user_activity_logs
--         where user_id = $1 and occurred_at >= now() - interval '90 days'
--         order by occurred_at desc;
--  * `pgcrypto` is used for gen_random_uuid() on managed Postgres versions
--    where it is not preinstalled.
-- ============================================================================

begin;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. user_consents -- one row per consent receipt (audit trail)
-- ---------------------------------------------------------------------------
create table if not exists public.user_consents (
  id                uuid primary key default gen_random_uuid(),
  user_id           text        not null,
  consent_accepted  boolean     not null,
  consent_timestamp timestamptz not null,
  ip_hash           text,
  user_agent        text,
  created_at        timestamptz not null default now(),

  constraint user_consents_user_id_not_blank
    check (length(btrim(user_id)) between 1 and 128),
  constraint user_consents_consent_timestamp_sane
    check (consent_timestamp <= now() + interval '5 minutes'),
  constraint user_consents_ip_hash_format
    check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$')
);

comment on table public.user_consents is
  'Consent receipts. Written only by data-collector-api with the service role.';

create index if not exists user_consents_user_id_idx
  on public.user_consents (user_id);

create index if not exists user_consents_user_id_created_at_idx
  on public.user_consents (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. user_activity_logs -- the 90-day record used for training
-- ---------------------------------------------------------------------------
create table if not exists public.user_activity_logs (
  id          uuid primary key default gen_random_uuid(),
  user_id     text        not null,
  event_type  text        not null,
  payload     jsonb       not null default '{}'::jsonb,
  occurred_at timestamptz not null,
  ingested_at timestamptz not null default now(),

  constraint user_activity_logs_user_id_not_blank
    check (length(btrim(user_id)) between 1 and 128),
  constraint user_activity_logs_event_type_not_blank
    check (length(btrim(event_type)) between 1 and 64),
  constraint user_activity_logs_payload_is_object
    check (jsonb_typeof(payload) = 'object'),
  constraint user_activity_logs_occurred_at_sane
    check (occurred_at <= now() + interval '5 minutes')
);

comment on table public.user_activity_logs is
  'Site activity events retained for 90 days and exported to the training pipeline.';

-- Primary 90-day access path: newest-first scans per user.
create index if not exists user_activity_logs_user_id_occurred_at_idx
  on public.user_activity_logs (user_id, occurred_at desc);

-- Cross-user retention sweeps / global exports.
create index if not exists user_activity_logs_occurred_at_idx
  on public.user_activity_logs (occurred_at desc);

-- Training pipeline often filters by signal kind.
create index if not exists user_activity_logs_event_type_idx
  on public.user_activity_logs (event_type, occurred_at desc);

-- ---------------------------------------------------------------------------
-- 3. Row Level Security: service role only
-- ---------------------------------------------------------------------------
alter table public.user_consents       enable row level security;
alter table public.user_activity_logs  enable row level security;

drop policy if exists "service_role_full_access_user_consents" on public.user_consents;
create policy "service_role_full_access_user_consents"
  on public.user_consents
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_full_access_user_activity_logs" on public.user_activity_logs;
create policy "service_role_full_access_user_activity_logs"
  on public.user_activity_logs
  for all
  to service_role
  using (true)
  with check (true);

-- Defence in depth: no client roles hold any grant on these tables.
revoke all on public.user_consents      from anon, authenticated;
revoke all on public.user_activity_logs from anon, authenticated;
grant select, insert, update, delete on public.user_consents      to service_role;
grant select, insert, update, delete on public.user_activity_logs to service_role;

-- ---------------------------------------------------------------------------
-- 4. Convenience function for the training pipeline (security definer so the
--    pipeline can run it with a restricted role while RLS stays enforced).
-- ---------------------------------------------------------------------------
create or replace function public.training_window(
  p_user_id   text,
  p_days      integer default 90,
  p_limit     integer default 10000
)
returns setof public.user_activity_logs
language sql
stable
security definer
set search_path = public, extensions
as $$
  select *
    from public.user_activity_logs
   where user_id = p_user_id
     and occurred_at >= now() - make_interval(days => least(greatest(p_days, 1), 365))
   order by occurred_at desc
   limit least(greatest(p_limit, 1), 100000);
$$;

revoke all on function public.training_window(text, integer, integer) from public, anon, authenticated;
grant execute on function public.training_window(text, integer, integer) to service_role;

commit;
