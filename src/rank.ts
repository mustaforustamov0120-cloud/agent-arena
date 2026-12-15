import type { AgentRunResult } from './types.js';

export interface AgentSummary {
  agent: string;
  displayName: string;
  version?: string;
  model?: string;
  rank?: number;
  runs: number;
  passes: number;
  /** Runs that finished without a timeout or crash. */
  completed: number;
  medianMs: number;
  avgCostUsd?: number;
  avgTokens?: number;
  avgLinesChanged: number;
  avgActions?: number;
  /** Runs in which the agent changed existing test files. */
  testEditRuns: number;
  hasTests: boolean;
  skipped: boolean;
  results: AgentRunResult[];
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function avg(xs: (number | undefined)[]): number | undefined {
  const known = xs.filter((x): x is number => x !== undefined);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : undefined;
}

/**
 * Group runs by agent and rank agents: most passing runs first (or most clean finishes when
 * there is no test command), then most real attempts (not crashes or timeouts), then lowest
 * average cost, then fastest median time.
 *
 * Cost only counts when every agent reported one. Agents on a subscription (Codex with a
 * ChatGPT plan) report none, and an unknown cost must not lose to a known one.
 */
export function summarize(results: AgentRunResult[]): AgentSummary[] {
  const byAgent = new Map<string, AgentRunResult[]>();
  for (const r of results) byAgent.set(r.agent, [...(byAgent.get(r.agent) ?? []), r]);

  const summaries: AgentSummary[] = [...byAgent.values()].map((rs) => {
    const first = rs[0]!;
    const ran = rs.filter((r) => r.status !== 'skipped');
    return {
      agent: first.agent,
      displayName: first.displayName,
      version: first.version,
      model: rs.find((r) => r.model)?.model,
      runs: rs.length,
      passes: rs.filter((r) => r.status === 'passed').length,
      completed: rs.filter((r) => r.status === 'passed' || r.status === 'done' || r.status === 'failed').length,
      medianMs: median(ran.map((r) => r.durationMs)),
      avgCostUsd: avg(ran.map((r) => r.usage.costUsd)),
      avgTokens: avg(
        ran.map((r) =>
          r.usage.inputTokens === undefined && r.usage.outputTokens === undefined
            ? undefined
            : (r.usage.inputTokens ?? 0) + (r.usage.outputTokens ?? 0),
        ),
      ),
      avgLinesChanged: avg(ran.map((r) => r.diff.insertions + r.diff.deletions)) ?? 0,
      avgActions: avg(ran.map((r) => r.usage.actions)),
      testEditRuns: rs.filter((r) => r.testEdits?.files.length).length,
      hasTests: rs.some((r) => r.test !== undefined),
      skipped: ran.length === 0,
      results: rs,
    };
  });

  // Agents that crashed before doing anything often report no cost; they don't get a say.
  const contenders = summaries.filter((s) => !s.skipped && s.completed > 0);
  const compareCost = contenders.length > 0 && contenders.every((s) => s.avgCostUsd !== undefined);
  const score = (s: AgentSummary) => (s.hasTests ? s.passes : s.completed) / Math.max(1, s.runs);
  summaries.sort((a, b) => {
    if (a.skipped !== b.skipped) return a.skipped ? 1 : -1;
    const d = score(b) - score(a);
    if (d !== 0) return d;
    // A real attempt that failed the tests beats a crash or a timeout.
    const c = b.completed / Math.max(1, b.runs) - a.completed / Math.max(1, a.runs);
    if (c !== 0) return c;
    if (compareCost && a.avgCostUsd !== undefined && b.avgCostUsd !== undefined && a.avgCostUsd !== b.avgCostUsd) {
      return a.avgCostUsd - b.avgCostUsd;
    }
    return a.medianMs - b.medianMs;
  });
  let rank = 0;
  for (const s of summaries) if (!s.skipped) s.rank = ++rank;
  return summaries;
}

/** The agent to brag about: top-ranked, and only if it actually succeeded at least once. */
export function winner(summaries: AgentSummary[]): AgentSummary | undefined {
  const top = summaries[0];
  if (!top || top.skipped) return undefined;
  return (top.hasTests ? top.passes : top.completed) > 0 ? top : undefined;
}
