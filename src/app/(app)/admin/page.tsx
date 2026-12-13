import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleAlert, CircleCheck, CircleDashed, OctagonAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isAdmin, loadAnalytics } from "@/lib/tenet/analytics";
import type { Analytics, Ratio } from "@/lib/tenet/analytics-core";
import { zonedMidnight, formatWhen } from "@/lib/tenet/time";
import { PageHeader } from "@/components/app/page-header";
import { VerdictChip } from "@/components/check/verdict-chip";
import { toggleDispute } from "./actions";
import { cn } from "@/lib/utils";

export const metadata = { title: "Analytics" };
export const dynamic = "force-dynamic";

const TZ = "Asia/Kolkata";
const RANGES = [
  { key: "7d", label: "7 days", days: 6 },
  { key: "14d", label: "14 days", days: 13 },
  { key: "30d", label: "30 days", days: 29 },
  { key: "all", label: "All", days: null },
] as const;

const pct = (r: Ratio) => (r.pct === null ? "—" : `${Math.round(r.pct * 100)}%`);
const usd = (n: number | null, dp = 2) => (n === null ? "—" : `$${n.toFixed(n !== 0 && n < 0.01 ? 4 : dp)}`);
const dur = (ms: number | null) => (ms === null ? "—" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`);

type Status = "ok" | "warn" | "stop" | "early";
const STATUS: Record<Status, { label: string; cls: string; Icon: typeof CircleCheck }> = {
  ok: { label: "On target", cls: "text-go", Icon: CircleCheck },
  warn: { label: "Below target", cls: "text-caution", Icon: CircleAlert },
  stop: { label: "Stop and rethink", cls: "text-nogo", Icon: OctagonAlert },
  early: { label: "Too early", cls: "text-ink-muted", Icon: CircleDashed },
};

/** Scope-doc targets. Higher-is-better unless `lower` is set. */
function judge(value: number | null, den: number, target: number, stop: number | null, lower = false): Status {
  if (value === null || den === 0) return "early";
  const good = lower ? value < target : value >= target;
  if (good) return "ok";
  if (stop !== null && (lower ? value >= stop : value < stop)) return "stop";
  return "warn";
}

function Card({ title, sub, children, className }: { title: string; sub?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("onyx-card flex min-w-0 flex-col gap-3 p-[18px] md:p-[22px]", className)}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-base font-semibold tracking-[-0.01em]">{title}</h2>
        {sub && <span className="text-[13px] text-ink-muted">{sub}</span>}
      </div>
      {children}
    </section>
  );
}

function Measure({ label, value, detail, target, status }: { label: string; value: string; detail: string; target: string; status: Status }) {
  const s = STATUS[status];
  return (
    <div className="onyx-card flex flex-col gap-2 p-[18px]">
      <span className="text-xs text-ink-muted">{label}</span>
      <span className="num text-[28px] font-semibold leading-none tracking-[-0.02em]">{value}</span>
      <span className="text-[13px] text-ink-soft">{detail}</span>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-white/5 pt-2 text-xs">
        <span className="text-ink-muted">Target {target}</span>
        <span className={cn("inline-flex items-center gap-1 font-medium", s.cls)}>
          <s.Icon className="size-3.5" strokeWidth={2.2} />
          {s.label}
        </span>
      </div>
    </div>
  );
}

function Bars({ rows, value, format }: { rows: Analytics["daily"]; value: (r: Analytics["daily"][number]) => number; format: (n: number) => string }) {
  const max = Math.max(...rows.map(value), 0);
  return (
    <div className="flex h-36 items-end gap-1" role="img" aria-label="Last 14 days">
      {rows.map((r) => {
        const v = value(r);
        const label = new Date(`${r.day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
        return (
          <div key={r.day} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${label}: ${format(v)}`}>
            <span className="num text-[10px] text-ink-muted opacity-0 group-hover:opacity-100">{format(v)}</span>
            <div className="w-full rounded-t-[3px] bg-brand/70 group-hover:bg-brand" style={{ height: max ? `${Math.max(2, (v / max) * 100)}%` : "2px", opacity: v ? 1 : 0.25 }} />
            <span className="num text-[10px] text-ink-muted">{label.split(" ")[0]}</span>
          </div>
        );
      })}
    </div>
  );
}

const th = "px-3 py-2 text-left text-xs font-medium text-ink-muted";
const td = "px-3 py-2.5 align-top";

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ range?: string; me?: string }> }) {
  const supabase = await createClient();
  if (!(await isAdmin(supabase))) notFound();

  const sp = await searchParams;
  const range = RANGES.find((r) => r.key === sp.range) ?? RANGES[3];
  const includeAdmins = sp.me === "1";
  const a = await loadAnalytics({ since: range.days === null ? null : zonedMidnight(TZ, range.days), includeAdmins, reportTz: TZ });
  const href = (r: string, me: boolean) => `/admin?range=${r}${me ? "&me=1" : ""}`;
  const c = a.cost;

  return (
    <>
      <PageHeader crumbs={["Settings", "Analytics"]} />
      <main className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 md:gap-4 md:p-6 md:pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Date range" className="flex h-[38px] rounded-[11px] border border-white/[.08] bg-field p-[3px]">
            {RANGES.map((r) => (
              <Link
                key={r.key}
                href={href(r.key, includeAdmins)}
                aria-current={r.key === range.key ? "page" : undefined}
                className={cn("flex items-center rounded-[8px] px-3 text-[13px] transition-colors sm:px-4", r.key === range.key ? "bg-[#1c1c23] text-ink ring-1 ring-inset ring-white/[.08]" : "text-ink-muted hover:text-ink")}
              >
                {r.label}
              </Link>
            ))}
          </nav>
          <Link href={href(range.key, !includeAdmins)} className="text-[13px] text-ink-soft underline-offset-4 hover:text-ink hover:underline">
            {includeAdmins ? "Including your own usage · exclude it" : "Excluding your own usage · include it"}
          </Link>
        </div>

        {c.overAlert && (
          <div role="alert" className="flex items-center gap-2 rounded-[14px] bg-nogo/10 px-4 py-3 text-sm text-nogo ring-1 ring-inset ring-nogo/30">
            <OctagonAlert className="size-4 shrink-0" />
            Today&apos;s spend is {usd(c.spendTodayUsd)}, over your {usd(c.alertUsd)} daily ceiling.
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 xl:grid-cols-3">
          <Measure label="Activation" value={pct(a.activation)} detail={`${a.activation.num} of ${a.activation.den} sign-ups saved a rulebook and got a verdict`} target="≥ 70%" status={judge(a.activation.pct, a.activation.den, 0.7, 0.5)} />
          <Measure
            label="Day-7 return"
            value={pct(a.day7)}
            detail={a.day7.den ? `${a.day7.num} of ${a.day7.den} came back 7+ days after their first verdict${a.day7.notYetEligible ? ` · ${a.day7.notYetEligible} not 7 days in yet` : ""}` : `No one is 7 days past their first verdict yet${a.day7.notYetEligible ? ` (${a.day7.notYetEligible} waiting)` : ""}`}
            target="≥ 50%"
            status={judge(a.day7.pct, a.day7.den, 0.5, 0.25)}
          />
          <Measure label="Checks per active user, last 7 days" value={a.checksPerActiveUserWeek === null ? "—" : a.checksPerActiveUserWeek.toFixed(1)} detail="Completed checks ÷ people with at least one" target="≥ 3" status={judge(a.checksPerActiveUserWeek, a.checksPerActiveUserWeek === null ? 0 : 1, 3, 2)} />
          <Measure label="Decision logged" value={pct(a.decisionLogged)} detail={`${a.decisionLogged.num} of ${a.decisionLogged.den} verdicts got taken, skipped or override`} target="≥ 60%" status={judge(a.decisionLogged.pct, a.decisionLogged.den, 0.6, null)} />
          <Measure label="Verdict disputed" value={pct(a.disputed)} detail={`${a.disputed.num} of ${a.disputed.den} verdicts marked wrong by the trader`} target="< 10%" status={judge(a.disputed.pct, a.disputed.den, 0.1, 0.2, true)} />
          <Measure label="Cost per active trader-day" value={usd(c.perTraderDayUsd)} detail={`${usd(c.spendUsd)} over ${c.activeTraderDays} trader-day${c.activeTraderDays === 1 ? "" : "s"}`} target="< $0.30" status={judge(c.perTraderDayUsd, c.activeTraderDays, 0.3, 1, true)} />
        </div>

        <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2">
          <Card title="Verdicts and what traders did" sub={`${a.counts.checksCompleted} verdicts · ${a.counts.openChecks} checks still waiting on an answer`}>
            <div className="-mx-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={th}>Verdict</th>
                    <th className={cn(th, "text-right")}>Count</th>
                    <th className={cn(th, "text-right")}>Taken</th>
                    <th className={cn(th, "text-right")}>Skipped</th>
                    <th className={cn(th, "text-right")}>Override</th>
                    <th className={cn(th, "text-right")}>No decision</th>
                  </tr>
                </thead>
                <tbody>
                  {a.verdictMix.map((v) => (
                    <tr key={v.verdict} className="border-t border-white/5">
                      <td className={td}><VerdictChip verdict={v.verdict} /></td>
                      {[v.count, v.taken, v.skipped, v.override, v.none].map((n, i) => (
                        <td key={i} className={cn(td, "num text-right", n === 0 && "text-ink-muted")}>{n}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-ink-muted">Taken after a NO GO is what the journal calls an override. Read the NO GO row for whether a verdict changes behaviour.</p>
          </Card>

          <Card title="Time to verdict" sub="From a check's first message to its first verdict">
            <div className="grid grid-cols-3 gap-3">
              {[
                { k: "Median, end to end", v: dur(a.timeToVerdict.medianMs) },
                { k: "Median model time", v: dur(a.timeToVerdict.medianModelMs) },
                { k: "Asked a question first", v: pct(a.timeToVerdict.askedQuestionFirst) },
              ].map((x) => (
                <div key={x.k} className="flex flex-col gap-1">
                  <span className="text-xs text-ink-muted">{x.k}</span>
                  <span className="num text-xl font-semibold">{x.v}</span>
                </div>
              ))}
            </div>
            <p className="text-xs text-ink-muted">End to end includes the trader answering Tenet&apos;s questions. Checks completed before 13 Dec use their last update time.</p>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2">
          <Card title="Verdicts per day" sub="Last 14 days, IST">
            <Bars rows={a.daily} value={(r) => r.checks} format={(n) => String(n)} />
          </Card>
          <Card title="OpenAI spend per day" sub={`Last 14 days, IST · today ${usd(c.spendTodayUsd)}${c.alertUsd !== null ? ` of ${usd(c.alertUsd)} ceiling` : " · no daily ceiling set"}`}>
            <Bars rows={a.daily} value={(r) => r.usd} format={(n) => usd(n)} />
          </Card>
        </div>

        <Card title="Cost" sub={`${usd(c.spendUsd)} in this range · ${usd(c.perCompletedCheckUsd, 3)} per verdict${c.unpricedCalls ? ` · ${c.unpricedCalls} calls on a model with no price on file` : ""}`}>
          <div className="-mx-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={th}>Call</th>
                  <th className={cn(th, "text-right")}>Calls</th>
                  <th className={cn(th, "text-right")}>Failed</th>
                  <th className={cn(th, "text-right")}>Input tokens</th>
                  <th className={cn(th, "text-right")}>Output tokens</th>
                  <th className={cn(th, "text-right")}>Spend</th>
                </tr>
              </thead>
              <tbody>
                {c.byKind.map((k) => (
                  <tr key={k.kind} className="border-t border-white/5">
                    <td className={td}>{{ evaluate: "Trade checks", structure: "Rulebook imports", transcribe: "Voice" }[k.kind]}</td>
                    <td className={cn(td, "num text-right")}>{k.calls}</td>
                    <td className={cn(td, "num text-right", k.failed ? "text-loss" : "text-ink-muted")}>{k.failed}</td>
                    <td className={cn(td, "num text-right")}>{k.inputTokens.toLocaleString("en-IN")}</td>
                    <td className={cn(td, "num text-right")}>{k.outputTokens.toLocaleString("en-IN")}</td>
                    <td className={cn(td, "num text-right")}>{usd(k.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ink-muted">Calculated from token counts at OpenAI list prices. Spend before 13 Dec was not recorded. Compare with the OpenAI usage page now and then.</p>
        </Card>

        <Card title="Testers" sub={`${a.counts.users} accounts · ${a.counts.signedUpInWindow} signed up in this range`}>
          <div className="-mx-3 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr>
                  <th className={th}>Email</th>
                  <th className={th}>Signed up</th>
                  <th className={th}>Stage</th>
                  <th className={cn(th, "text-right")}>Checks</th>
                  <th className={cn(th, "text-right")}>Verdicts</th>
                  <th className={cn(th, "text-right")}>Decisions</th>
                  <th className={th}>Last active</th>
                  <th className={cn(th, "text-right")}>Spend</th>
                </tr>
              </thead>
              <tbody>
                {a.testers.map((u) => (
                  <tr key={u.id} className="border-t border-white/5">
                    <td className={cn(td, "max-w-[220px] truncate")}>{u.email ?? "—"}{u.isAdmin && <span className="ml-1.5 text-xs text-ink-muted">(you)</span>}</td>
                    <td className={cn(td, "num whitespace-nowrap text-ink-soft")}>{formatWhen(u.signedUp, TZ)}</td>
                    <td className={cn(td, "whitespace-nowrap", u.stage === "Activated" ? "text-go" : "text-caution")}>{u.stage}</td>
                    <td className={cn(td, "num text-right")}>{u.checks}</td>
                    <td className={cn(td, "num text-right")}>{u.completed}</td>
                    <td className={cn(td, "num text-right")}>{u.decisions}</td>
                    <td className={cn(td, "num whitespace-nowrap text-ink-soft")}>{u.lastActive ? formatWhen(u.lastActive, TZ) : "—"}</td>
                    <td className={cn(td, "num text-right")}>{usd(u.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-ink-muted">Anyone not marked Activated is the scope doc&apos;s first thing to act on: signed up, never reached a verdict.</p>
        </Card>

        <Card title="Recent verdicts" sub="Mark a verdict disputed when a tester tells you it was wrong">
          <div className="-mx-3 overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Tester</th>
                  <th className={th}>Verdict</th>
                  <th className={th}>Summary</th>
                  <th className={th}>Decision</th>
                  <th className={cn(th, "text-right")}>Cost</th>
                  <th className={th}>Disputed</th>
                </tr>
              </thead>
              <tbody>
                {a.recent.map((r) => (
                  <tr key={r.id} className={cn("border-t border-white/5", r.disputedAt && "bg-nogo/[.05]")}>
                    <td className={cn(td, "num whitespace-nowrap text-ink-soft")}>{formatWhen(r.completedAt, TZ)}</td>
                    <td className={cn(td, "max-w-[160px] truncate text-ink-soft")}>{r.email ?? "—"}</td>
                    <td className={td}>{r.verdict && <VerdictChip verdict={r.verdict} />}</td>
                    <td className={cn(td, "max-w-[320px] text-ink-soft")}><span className="line-clamp-2">{r.summary ?? "—"}</span></td>
                    <td className={cn(td, "capitalize", !r.decision && "text-ink-muted")}>{r.decision ?? "None"}</td>
                    <td className={cn(td, "num text-right")}>{usd(r.usd, 3)}</td>
                    <td className={td}>
                      <form action={toggleDispute} className="flex items-center gap-2">
                        <input type="hidden" name="checkId" value={r.id} />
                        <input type="hidden" name="disputed" value={r.disputedAt ? "0" : "1"} />
                        {r.disputedAt ? (
                          <>
                            <span className="max-w-[140px] truncate text-xs text-nogo" title={r.disputeNote ?? undefined}>{r.disputeNote || "Disputed"}</span>
                            <button className="text-xs text-ink-muted underline-offset-4 hover:text-ink hover:underline">Clear</button>
                          </>
                        ) : (
                          <>
                            <input name="note" placeholder="What was wrong?" maxLength={500} className="onyx-field h-8 w-36 rounded-[8px] px-2 text-xs" />
                            <button className="whitespace-nowrap text-xs text-ink-soft underline-offset-4 hover:text-ink hover:underline">Mark</button>
                          </>
                        )}
                      </form>
                    </td>
                  </tr>
                ))}
                {!a.recent.length && (
                  <tr className="border-t border-white/5"><td colSpan={7} className={cn(td, "text-ink-muted")}>No verdicts in this range.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </main>
    </>
  );
}
