import "server-only";
import type { CallMeta, Usage } from "@/lib/openai";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * OpenAI list prices in USD. Text models are per 1M tokens; audio models per minute.
 * Sources: developers.openai.com model pages (checked 12–13 Dec 2026). Update when OpenAI changes prices
 * or Tenet changes model. Unknown models record tokens with a null cost and log a warning.
 */
type TextPrice = { input: number; cachedInput: number; output: number };
const TEXT_PRICES: Record<string, TextPrice> = {
  "gpt-6.2-sol": { input: 2.0, cachedInput: 0.1, output: 10.0 },
  "gpt-5": { input: 1.25, cachedInput: 0.125, output: 10.0 }, // retired 11 Dec 2026; kept for history
};
const AUDIO_PER_MINUTE: Record<string, number> = {
  "whisper-1": 0.006,
};

/** Strips a dated snapshot suffix (gpt-5-2025-08-07 → gpt-5) so snapshots share their family's price. */
function family(model: string) {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function textCostUsd(model: string, u: Usage): number | null {
  const p = TEXT_PRICES[model] ?? TEXT_PRICES[family(model)];
  if (!p) return null;
  const uncached = Math.max(0, u.inputTokens - u.cachedInputTokens);
  return (uncached * p.input + u.cachedInputTokens * p.cachedInput + u.outputTokens * p.output) / 1_000_000;
}

export function audioCostUsd(model: string, seconds: number): number | null {
  const perMin = AUDIO_PER_MINUTE[model];
  if (perMin === undefined) return null;
  return (seconds / 60) * perMin;
}

type Kind = "evaluate" | "structure" | "transcribe";

/**
 * Stores one OpenAI call for cost tracking. Never throws: a failure to record must not fail the user's request.
 * Written with the service role so testers cannot read or alter spend.
 */
export async function recordAiCall(input: {
  userId: string;
  kind: Kind;
  checkId?: string | null;
  ok: boolean;
  meta: CallMeta;
  audioSeconds?: number | null;
}) {
  try {
    const { meta } = input;
    const u = meta.usage;
    let cost: number | null = null;
    if (!input.ok && !u) cost = 0; // rejected or unanswered: OpenAI does not bill it
    else if (input.kind === "transcribe") cost = input.audioSeconds != null ? audioCostUsd(meta.model, input.audioSeconds) : null;
    else if (u) cost = textCostUsd(meta.model, u);
    if (cost === null) console.warn("[costs] no price on file for", meta.model);

    const admin = createAdminClient();
    if (!admin) {
      console.warn("[costs] SUPABASE_SECRET_KEY missing; call not recorded");
      return;
    }
    const { error } = await admin.from("ai_calls").insert({
      user_id: input.userId,
      check_id: input.checkId ?? null,
      kind: input.kind,
      model: meta.model,
      ok: input.ok,
      http_status: meta.httpStatus,
      input_tokens: u?.inputTokens ?? 0,
      cached_input_tokens: u?.cachedInputTokens ?? 0,
      output_tokens: u?.outputTokens ?? 0,
      reasoning_tokens: u?.reasoningTokens ?? 0,
      audio_seconds: input.audioSeconds ?? null,
      cost_usd: cost,
      latency_ms: meta.latencyMs,
    });
    if (error) console.error("[costs] insert", error.message);
  } catch (e) {
    console.error("[costs]", e);
  }
}
