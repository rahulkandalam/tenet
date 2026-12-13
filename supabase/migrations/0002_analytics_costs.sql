-- Tenet v2 · analytics and cost tracking (two-week scope, items 3 and 4)
-- Paste into Supabase → SQL Editor and run once. Safe to re-run.
-- After running, mark yourself as admin (replace the email):
--   update public.profiles set is_admin = true
--   where id = (select id from auth.users where email = 'you@example.com');

-- ───────────────────────── admin flag ─────────────────────────
-- Not user-editable: 0001 grants authenticated users update on (full_name, timezone) only.
alter table public.profiles add column if not exists is_admin boolean not null default false;

-- ───────────────────────── checks: verdict time + disputes ─────────────────────────
alter table public.checks add column if not exists completed_at timestamptz;   -- first time the check reached a verdict
alter table public.checks add column if not exists disputed_at timestamptz;    -- trader told us the verdict was wrong
alter table public.checks add column if not exists dispute_note text;

-- Best available backfill for checks completed before this column existed.
update public.checks set completed_at = updated_at where status = 'complete' and completed_at is null;

-- ───────────────────────── one row per OpenAI call ─────────────────────────
-- Written only by the server with the secret key (no insert policy for users), so a tester cannot alter spend.
create table if not exists public.ai_calls (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  check_id uuid references public.checks (id) on delete set null,
  kind text not null check (kind in ('evaluate', 'structure', 'transcribe')),
  model text not null,
  ok boolean not null,
  http_status integer,
  input_tokens integer not null default 0,
  cached_input_tokens integer not null default 0,
  output_tokens integer not null default 0,        -- includes reasoning tokens
  reasoning_tokens integer not null default 0,
  audio_seconds numeric,
  cost_usd numeric(12, 6),                          -- null when the model has no price on file
  latency_ms integer,
  created_at timestamptz not null default now()
);
create index if not exists ai_calls_time on public.ai_calls (created_at desc);
create index if not exists ai_calls_user_time on public.ai_calls (user_id, created_at desc);
create index if not exists ai_calls_check on public.ai_calls (check_id);

alter table public.ai_calls enable row level security;
-- No policies: only the service role (server) reads or writes. Users see nothing here.
