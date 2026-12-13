/**
 * Cohort analytics for the two-week test. Pure functions over plain rows, so they can be tested without a database.
 * Definitions follow the "What we measure" table in the two-week scope doc.
 */

export type Verdict = "GO AHEAD" | "PROCEED WITH CAUTION" | "NO GO" | "PROMPT";
export type DecisionKind = "taken" | "skipped" | "override";

export type UserRow = { id: string; email: string | null; createdAt: string; lastSignInAt: string | null; timezone: string; isAdmin: boolean };
export type RulebookRow = { userId: string; createdAt: string };
export type CheckRow = {
  id: string;
  userId: string;
  status: "open" | "complete";
  verdict: Verdict | null;
  summary: string | null;
  createdAt: string;
  completedAt: string | null;
  disputedAt: string | null;
  disputeNote: string | null;
};
export type DecisionRow = { checkId: string; decision: DecisionKind };
export type MessageRow = { checkId: string; createdAt: string };
export type AiCallRow = {
  userId: string;
  checkId: string | null;
  kind: "evaluate" | "structure" | "transcribe";
  ok: boolean;
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number | null;
  createdAt: string;
};

export type Data = {
  users: UserRow[];
  rulebooks: RulebookRow[];
  checks: CheckRow[];
  decisions: DecisionRow[];
  userMessages: MessageRow[];
  aiCalls: AiCallRow[];
};

export type Options = {
  now: Date;
  /** Window start; null = all time. Applies to sign-ups, checks and spend. */
  since: Date | null;
  includeAdmins: boolean;
  /** Time zone for the daily series and "today". */
  reportTz: string;
  dailySpendAlertUsd: number | null;
};

export type Ratio = { num: number; den: number; pct: number | null };
const ratio = (num: number, den: number): Ratio => ({ num, den, pct: den ? num / den : null });

const DAY = 86_400_000;
const VERDICTS = ["GO AHEAD", "PROCEED WITH CAUTION", "NO GO"] as const;
const DECISIONS = ["taken", "skipped", "override"] as const;

/** YYYY-MM-DD of an instant in a time zone. */
export function dayKey(iso: string | Date, tz: string) {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const t = (iso: string) => new Date(iso).getTime();
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function computeAnalytics(data: Data, o: Options) {
  const nowMs = o.now.getTime();
  const sinceMs = o.since?.getTime() ?? -Infinity;
  const inWindow = (iso: string | null) => !!iso && t(iso) >= sinceMs;

  const users = data.users.filter((u) => o.includeAdmins || !u.isAdmin);
  const userIds = new Set(users.map((u) => u.id));
  const tzOf = new Map(users.map((u) => [u.id, u.timezone || "Asia/Kolkata"]));

  const checks = data.checks.filter((c) => userIds.has(c.userId));
  const decisionOf = new Map(data.decisions.map((d) => [d.checkId, d.decision]));
  const calls = data.aiCalls.filter((c) => userIds.has(c.userId));

  // Per-user facts (all time: activation and return are properties of the person, not the window).
  const firstRulebook = new Map<string, number>();
  for (const r of data.rulebooks) if (userIds.has(r.userId)) firstRulebook.set(r.userId, Math.min(firstRulebook.get(r.userId) ?? Infinity, t(r.createdAt)));
  const completedAll = checks.filter((c) => c.completedAt);
  const firstVerdict = new Map<string, number>();
  for (const c of completedAll) firstVerdict.set(c.userId, Math.min(firstVerdict.get(c.userId) ?? Infinity, t(c.completedAt!)));
  const checkTimes = new Map<string, number[]>();
  for (const c of checks) checkTimes.set(c.userId, [...(checkTimes.get(c.userId) ?? []), t(c.createdAt)]);

  // ── Activation: of people who signed up in the window, how many saved a rulebook and reached a verdict.
  const cohort = users.filter((u) => inWindow(u.createdAt));
  const activated = cohort.filter((u) => firstRulebook.has(u.id) && firstVerdict.has(u.id));
  const activation = ratio(activated.length, cohort.length);

  // ── Day-7 return: activated people whose first verdict is 7+ days old, who ran any check 7+ days after it.
  const eligible = activated.filter((u) => nowMs - firstVerdict.get(u.id)! >= 7 * DAY);
  const returned = eligible.filter((u) => (checkTimes.get(u.id) ?? []).some((ct) => ct - firstVerdict.get(u.id)! >= 7 * DAY));
  const day7 = { ...ratio(returned.length, eligible.length), notYetEligible: activated.length - eligible.length };

  // ── Checks per active user, last 7 days (completed checks ÷ people with at least one).
  const last7 = completedAll.filter((c) => nowMs - t(c.completedAt!) < 7 * DAY);
  const active7 = new Set(last7.map((c) => c.userId));
  const checksPerActiveUserWeek = active7.size ? last7.length / active7.size : null;

  // ── Window-scoped check stats.
  const started = checks.filter((c) => inWindow(c.createdAt));
  const completed = checks.filter((c) => inWindow(c.completedAt));
  const decisionLogged = ratio(completed.filter((c) => decisionOf.has(c.id)).length, completed.length);
  const disputed = ratio(completed.filter((c) => c.disputedAt).length, completed.length);

  // Time to verdict: first message → first verdict. Questions asked first: user turns before the verdict, minus one.
  const ttv = completed.map((c) => t(c.completedAt!) - t(c.createdAt)).filter((ms) => ms >= 0);
  const turnsBefore = new Map<string, number>();
  const completedAtOf = new Map(completed.map((c) => [c.id, t(c.completedAt!)]));
  for (const m of data.userMessages) {
    const done = completedAtOf.get(m.checkId);
    if (done !== undefined && t(m.createdAt) <= done) turnsBefore.set(m.checkId, (turnsBefore.get(m.checkId) ?? 0) + 1);
  }
  const askedFirst = completed.filter((c) => (turnsBefore.get(c.id) ?? 1) > 1).length;
  const evalLatency = calls.filter((c) => c.kind === "evaluate" && c.ok && c.latencyMs != null && inWindow(c.createdAt)).map((c) => c.latencyMs!);
  const timeToVerdict = {
    medianMs: median(ttv),
    medianModelMs: median(evalLatency),
    askedQuestionFirst: ratio(askedFirst, completed.length),
  };

  // Verdict mix (final verdict of completed checks) and what the trader did about each.
  const verdictMix = VERDICTS.map((v) => {
    const rows = completed.filter((c) => c.verdict === v);
    const by = Object.fromEntries(DECISIONS.map((d) => [d, rows.filter((c) => decisionOf.get(c.id) === d).length])) as Record<DecisionKind, number>;
    return { verdict: v, count: rows.length, ...by, none: rows.length - sum(DECISIONS.map((d) => by[d])) };
  });
  const decisionMix = DECISIONS.map((d) => ({ decision: d, count: completed.filter((c) => decisionOf.get(c.id) === d).length }));
  const openChecks = started.filter((c) => c.status === "open").length;

  // ── Cost.
  const wCalls = calls.filter((c) => inWindow(c.createdAt));
  const spend = sum(wCalls.map((c) => c.costUsd ?? 0));
  const unpriced = wCalls.filter((c) => c.costUsd === null).length;
  const traderDays = new Set(wCalls.map((c) => `${c.userId}|${dayKey(c.createdAt, tzOf.get(c.userId) ?? o.reportTz)}`));
  const today = dayKey(o.now, o.reportTz);
  const spendToday = sum(calls.filter((c) => dayKey(c.createdAt, o.reportTz) === today).map((c) => c.costUsd ?? 0));
  const costByKind = (["evaluate", "structure", "transcribe"] as const).map((k) => {
    const rows = wCalls.filter((c) => c.kind === k);
    return { kind: k, calls: rows.length, failed: rows.filter((c) => !c.ok).length, usd: sum(rows.map((c) => c.costUsd ?? 0)), inputTokens: sum(rows.map((c) => c.inputTokens)), outputTokens: sum(rows.map((c) => c.outputTokens)) };
  });
  const evalSpendByCheck = new Map<string, number>();
  for (const c of calls) if (c.checkId) evalSpendByCheck.set(c.checkId, (evalSpendByCheck.get(c.checkId) ?? 0) + (c.costUsd ?? 0));
  const cost = {
    spendUsd: spend,
    activeTraderDays: traderDays.size,
    perTraderDayUsd: traderDays.size ? spend / traderDays.size : null,
    perCompletedCheckUsd: completed.length ? sum(completed.map((c) => evalSpendByCheck.get(c.id) ?? 0)) / completed.length : null,
    spendTodayUsd: spendToday,
    alertUsd: o.dailySpendAlertUsd,
    overAlert: o.dailySpendAlertUsd != null && spendToday >= o.dailySpendAlertUsd,
    unpricedCalls: unpriced,
    byKind: costByKind,
  };

  // ── Last 14 days, one row per day in the report time zone.
  const daily = Array.from({ length: 14 }, (_, i) => {
    const key = dayKey(new Date(nowMs - (13 - i) * DAY), o.reportTz);
    return {
      day: key,
      checks: completedAll.filter((c) => dayKey(c.completedAt!, o.reportTz) === key).length,
      activeUsers: new Set(calls.filter((c) => dayKey(c.createdAt, o.reportTz) === key).map((c) => c.userId)).size,
      usd: sum(calls.filter((c) => dayKey(c.createdAt, o.reportTz) === key).map((c) => c.costUsd ?? 0)),
    };
  });

  // ── Per tester: who is stuck, who is engaged.
  const testers = users
    .map((u) => {
      const mine = checks.filter((c) => c.userId === u.id);
      const lastCheck = mine.reduce<number | null>((a, c) => Math.max(a ?? 0, t(c.createdAt)), null);
      const stage = !firstRulebook.has(u.id) ? "No rulebook" : !firstVerdict.has(u.id) ? (mine.length ? "No verdict yet" : "No check yet") : "Activated";
      return {
        id: u.id,
        email: u.email,
        isAdmin: u.isAdmin,
        signedUp: u.createdAt,
        stage,
        checks: mine.length,
        completed: mine.filter((c) => c.completedAt).length,
        decisions: mine.filter((c) => decisionOf.has(c.id)).length,
        lastActive: lastCheck ? new Date(lastCheck).toISOString() : u.lastSignInAt,
        usd: sum(calls.filter((c) => c.userId === u.id).map((c) => c.costUsd ?? 0)),
      };
    })
    .sort((a, b) => t(b.signedUp) - t(a.signedUp));

  const emailOf = new Map(users.map((u) => [u.id, u.email]));
  const recent = completed
    .sort((a, b) => t(b.completedAt!) - t(a.completedAt!))
    .slice(0, 50)
    .map((c) => ({
      id: c.id,
      email: emailOf.get(c.userId) ?? null,
      completedAt: c.completedAt!,
      verdict: c.verdict,
      summary: c.summary,
      decision: decisionOf.get(c.id) ?? null,
      usd: evalSpendByCheck.get(c.id) ?? 0,
      disputedAt: c.disputedAt,
      disputeNote: c.disputeNote,
    }));

  return {
    counts: { users: users.length, signedUpInWindow: cohort.length, checksStarted: started.length, checksCompleted: completed.length, openChecks },
    activation,
    day7,
    checksPerActiveUserWeek,
    decisionLogged,
    disputed,
    timeToVerdict,
    verdictMix,
    decisionMix,
    cost,
    daily,
    testers,
    recent,
  };
}

export type Analytics = ReturnType<typeof computeAnalytics>;
