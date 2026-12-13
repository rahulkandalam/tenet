import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { computeAnalytics, type Data, type Options } from "@/lib/tenet/analytics-core";

/** True only for a signed-in user whose profile has is_admin (set by SQL, not editable from the app). */
export async function isAdmin(supabase: SupabaseClient) {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return false;
  const { data } = await supabase.from("profiles").select("is_admin").eq("id", auth.user.id).maybeSingle();
  return data?.is_admin === true;
}

const PAGE = 1000;

/** Reads every row of a table in pages (PostgREST caps a single response). */
async function all<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

/** Loads cohort data with the service role. Call only after isAdmin() has passed. */
export async function loadAnalytics(opts: Omit<Options, "now" | "dailySpendAlertUsd">) {
  const admin = createAdminClient();
  if (!admin) throw new Error("SUPABASE_SECRET_KEY is not set on the server.");

  const authUsers: { id: string; email?: string; created_at: string; last_sign_in_at?: string | null }[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE });
    if (error) throw new Error(error.message);
    authUsers.push(...data.users);
    if (data.users.length < PAGE) break;
  }

  const [profiles, rulebooks, checks, decisions, messages, calls] = await Promise.all([
    all<{ id: string; timezone: string; is_admin: boolean }>((a, b) => admin.from("profiles").select("id, timezone, is_admin").range(a, b)),
    all<{ user_id: string; created_at: string }>((a, b) => admin.from("rulebooks").select("user_id, created_at").range(a, b)),
    all<{ id: string; user_id: string; status: "open" | "complete"; verdict: Data["checks"][number]["verdict"]; summary: string | null; created_at: string; completed_at: string | null; disputed_at: string | null; dispute_note: string | null }>((a, b) =>
      admin.from("checks").select("id, user_id, status, verdict, summary, created_at, completed_at, disputed_at, dispute_note").order("created_at").range(a, b),
    ),
    all<{ check_id: string; decision: "taken" | "skipped" | "override" }>((a, b) => admin.from("decisions").select("check_id, decision").range(a, b)),
    all<{ check_id: string; created_at: string }>((a, b) => admin.from("check_messages").select("check_id, created_at").eq("role", "user").range(a, b)),
    all<{ user_id: string; check_id: string | null; kind: "evaluate" | "structure" | "transcribe"; ok: boolean; cost_usd: number | string | null; input_tokens: number; output_tokens: number; latency_ms: number | null; created_at: string }>((a, b) =>
      admin.from("ai_calls").select("user_id, check_id, kind, ok, cost_usd, input_tokens, output_tokens, latency_ms, created_at").order("id").range(a, b),
    ),
  ]);

  const prof = new Map(profiles.map((p) => [p.id, p]));
  const data: Data = {
    users: authUsers.map((u) => ({
      id: u.id,
      email: u.email ?? null,
      createdAt: u.created_at,
      lastSignInAt: u.last_sign_in_at ?? null,
      timezone: prof.get(u.id)?.timezone ?? "Asia/Kolkata",
      isAdmin: prof.get(u.id)?.is_admin === true,
    })),
    rulebooks: rulebooks.map((r) => ({ userId: r.user_id, createdAt: r.created_at })),
    checks: checks.map((c) => ({
      id: c.id,
      userId: c.user_id,
      status: c.status,
      verdict: c.verdict,
      summary: c.summary,
      createdAt: c.created_at,
      completedAt: c.completed_at,
      disputedAt: c.disputed_at,
      disputeNote: c.dispute_note,
    })),
    decisions: decisions.map((d) => ({ checkId: d.check_id, decision: d.decision })),
    userMessages: messages.map((m) => ({ checkId: m.check_id, createdAt: m.created_at })),
    aiCalls: calls.map((c) => ({
      userId: c.user_id,
      checkId: c.check_id,
      kind: c.kind,
      ok: c.ok,
      costUsd: c.cost_usd === null ? null : Number(c.cost_usd), // numeric arrives as a string
      inputTokens: c.input_tokens,
      outputTokens: c.output_tokens,
      latencyMs: c.latency_ms,
      createdAt: c.created_at,
    })),
  };

  // Daily spend ceiling for the cohort: $10, set 13 Dec 2026. DAILY_SPEND_ALERT_USD overrides it without a code change.
  const alert = Number(process.env.DAILY_SPEND_ALERT_USD ?? 10);
  return computeAnalytics(data, { ...opts, now: new Date(), dailySpendAlertUsd: Number.isFinite(alert) && alert > 0 ? alert : null });
}

/** Marks or clears a disputed verdict. Caller must have passed isAdmin(). */
export async function setDispute(checkId: string, disputed: boolean, note: string | null) {
  const admin = createAdminClient();
  if (!admin) throw new Error("SUPABASE_SECRET_KEY is not set on the server.");
  const { error } = await admin
    .from("checks")
    .update(disputed ? { disputed_at: new Date().toISOString(), dispute_note: note } : { disputed_at: null, dispute_note: null })
    .eq("id", checkId);
  if (error) throw new Error(error.message);
}
