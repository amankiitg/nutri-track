-- --------------------------------------------------------------------------- --
-- Auto-draft state: which email was drafted in Resend and from what content.
--
-- The parse-meal service runs a draft pass at startup, on every Render deploy.
-- It hashes each email's rendered HTML and .txt, and this table is how a second
-- boot knows the draft is unchanged (skip), changed (update the same draft), or
-- missing (create once). Rows are keyed by the email name and are written only
-- through the secret-gated functions below, which reuse the existing
-- 'email_sync_server_secret' Vault row and EMAIL_SYNC_SECRET. No client role can
-- read or write the table directly.
--
-- Rollback: supabase/rollback/20261231200000_broadcast_drafts.sql
-- --------------------------------------------------------------------------- --

create table public.broadcast_drafts (
  name text primary key,
  content_hash text not null,
  resend_draft_id text not null,
  updated_at timestamptz not null default now()
);

alter table public.broadcast_drafts enable row level security;

revoke all on public.broadcast_drafts from anon, authenticated;
grant all on public.broadcast_drafts to service_role;

create or replace function public.broadcast_draft_get(p_secret text, p_name text)
returns table (content_hash text, resend_draft_id text)
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  perform public.email_sync_check_secret(p_secret);
  return query
    select b.content_hash, b.resend_draft_id
      from public.broadcast_drafts b
     where b.name = p_name;
end $$;

revoke execute on function public.broadcast_draft_get(text, text) from public;
grant execute on function public.broadcast_draft_get(text, text) to anon;

create or replace function public.broadcast_draft_record(
  p_secret text,
  p_name text,
  p_content_hash text,
  p_resend_draft_id text
)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  perform public.email_sync_check_secret(p_secret);
  insert into public.broadcast_drafts (name, content_hash, resend_draft_id, updated_at)
  values (p_name, p_content_hash, p_resend_draft_id, now())
  on conflict (name) do update
    set content_hash = excluded.content_hash,
        resend_draft_id = excluded.resend_draft_id,
        updated_at = excluded.updated_at;
end $$;

revoke execute on function public.broadcast_draft_record(text, text, text, text) from public;
grant execute on function public.broadcast_draft_record(text, text, text, text) to anon;
