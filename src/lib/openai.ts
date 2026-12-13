import "server-only";

type Effort = "minimal" | "low" | "medium" | "high";

/** Token counts as OpenAI reports them; null when the call never got a response body. */
export type Usage = { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number };

/** What every call reports for cost tracking, success or not. */
export type CallMeta = { model: string; latencyMs: number; httpStatus: number | null; usage: Usage | null };

export type ChatJSONResult<T> =
  | ({ ok: true; data: T; raw: string } & CallMeta)
  | ({ ok: false; error: "timeout" | "empty" | "bad_json" | "upstream" | "config"; message: string } & CallMeta);

function readUsage(u: unknown): Usage | null {
  if (!u || typeof u !== "object") return null;
  const x = u as {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  return {
    inputTokens: x.prompt_tokens ?? 0,
    cachedInputTokens: x.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: x.completion_tokens ?? 0,
    reasoningTokens: x.completion_tokens_details?.reasoning_tokens ?? 0,
  };
}

function isTimeout(e: unknown) {
  const name = e instanceof Error ? e.name : "";
  const msg = e instanceof Error ? e.message : String(e);
  return name === "TimeoutError" || name === "AbortError" || /timeout|timed out|aborted/i.test(msg);
}

/** Default model. gpt-5 was shut down by OpenAI on 11 Dec 2026; gpt-6.2-sol is its listed replacement.
 *  Override with OPENAI_MODEL (Vercel env) to switch models without a code change. */
export const DEFAULT_MODEL = process.env.OPENAI_MODEL || "gpt-6.2-sol";

/** Chat Completions in JSON mode. Mirrors the v1 call (low effort, 59 s budget). */
export async function chatJSON<T>(opts: {
  system: string;
  user: string;
  images?: string[]; // URLs or data URLs
  model?: string;
  effort?: Effort;
  maxTokens?: number;
  timeoutMs?: number;
}): Promise<ChatJSONResult<T>> {
  const key = process.env.OPENAI_API_KEY;
  const model = opts.model ?? DEFAULT_MODEL;
  const started = Date.now();
  const meta = (httpStatus: number | null, usage: Usage | null = null): CallMeta => ({ model, latencyMs: Date.now() - started, httpStatus, usage });
  if (!key) return { ok: false, error: "config", message: "OPENAI_API_KEY is not configured.", ...meta(null) };
  const content = opts.images?.length
    ? [{ type: "text", text: opts.user }, ...opts.images.map((url) => ({ type: "image_url", image_url: { url } }))]
    : opts.user;

  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: opts.system },
          { role: "user", content },
        ],
        response_format: { type: "json_object" },
        max_completion_tokens: opts.maxTokens ?? 4000,
        reasoning_effort: opts.effort ?? "low",
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 59_000),
    });
  } catch (e) {
    if (isTimeout(e)) return { ok: false, error: "timeout", message: "Tenet is taking unusually long. Please try again.", ...meta(null) };
    return { ok: false, error: "upstream", message: "Could not reach the model. Please try again.", ...meta(null) };
  }

  if (!res.ok) {
    const txt = await res.text();
    if (res.status === 408 || res.status === 504 || /timeout|timed out/i.test(txt)) {
      return { ok: false, error: "timeout", message: "Tenet is taking unusually long. Please try again.", ...meta(res.status) };
    }
    console.error("[openai]", res.status, txt.slice(0, 500));
    return { ok: false, error: "upstream", message: `The model returned an error (${res.status}). Please try again.`, ...meta(res.status) };
  }

  const j = await res.json();
  const choice = j?.choices?.[0];
  const raw: string = choice?.message?.content ?? "";
  const usage = readUsage(j?.usage);
  console.log("[openai]", model, "finish:", choice?.finish_reason, "usage:", JSON.stringify(j?.usage), "ms:", Date.now() - started);
  if (!raw) {
    return {
      ok: false,
      error: "empty",
      message: choice?.finish_reason === "length" ? "The response was cut off. Please try a shorter input." : "The model returned an empty response. Please try again.",
      ...meta(res.status, usage),
    };
  }
  try {
    return { ok: true, data: JSON.parse(raw) as T, raw, ...meta(res.status, usage) };
  } catch {
    return { ok: false, error: "bad_json", message: "The model returned an unreadable response. Please try again.", ...meta(res.status, usage) };
  }
}
