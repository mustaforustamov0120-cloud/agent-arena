import type { AgentSummary } from '../rank.js';
import type { ArenaRun } from '../types.js';
import { HOMEPAGE } from '../version.js';
import { fmtCost, fmtDuration, fmtTokens, medal } from './format.js';

function resultCell(s: AgentSummary): string {
  if (s.skipped) return 'not installed';
  return baseResult(s) + (s.testEditRuns ? ' ⚠' : '');
}

function baseResult(s: AgentSummary): string {
  if (s.hasTests) return s.runs > 1 ? `${s.passes}/${s.runs} pass` : s.passes ? '✅ pass' : `❌ ${s.results[0]!.status}`;
  const r = s.results[0]!;
  return s.runs > 1 ? `${s.completed}/${s.runs} done` : r.status === 'done' ? '✔ done' : `❌ ${r.status}`;
}

function rows(summaries: AgentSummary[]): string[][] {
  return summaries.map((s) => [
    medal(s.rank),
    s.displayName,
    s.model ?? '—',
    resultCell(s),
    fmtDuration(s.medianMs),
    fmtCost(s.avgCostUsd),
    fmtTokens(s.avgTokens),
    s.skipped ? '—' : `±${Math.round(s.avgLinesChanged)}`,
  ]);
}

const HEAD = ['', 'Agent', 'Model', 'Result', 'Time', 'Cost', 'Tokens', 'Lines'];

/** Width as a terminal shows it: emoji take two columns. */
function width(s: string): number {
  let w = 0;
  for (const ch of s) w += /\p{Emoji_Presentation}/u.test(ch) ? 2 : ch === '️' ? 0 : 1;
  return w;
}

export function terminalTable(summaries: AgentSummary[]): string {
  const all = [HEAD, ...rows(summaries)];
  const widths = HEAD.map((_, i) => Math.max(...all.map((r) => width(r[i]!))));
  const line = (r: string[]) => r.map((c, i) => c + ' '.repeat(widths[i]! - width(c))).join('  ');
  return [line(HEAD), widths.map((w) => '─'.repeat(w)).join('  '), ...all.slice(1).map(line)].join('\n');
}

/** A Markdown table to paste into a PR, an issue, Reddit or X. */
export function markdownSummary(run: ArenaRun, summaries: AgentSummary[]): string {
  const editors = summaries.filter((x) => x.testEditRuns).map((x) => x.displayName);
  const table = [
    `| ${HEAD.map((h) => h || 'Rank').join(' | ')} |`,
    `|${HEAD.map(() => '---').join('|')}|`,
    ...rows(summaries).map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
  return [
    `### agent-arena: ${run.repoName}`,
    '',
    `> ${run.task.split(/\r?\n/)[0]}`,
    '',
    table,
    '',
    ...(editors.length ? [`⚠ ${editors.join(', ')} edited existing test files; the edits were ${run.protectTests ? 'reverted before judging' : 'kept'}.`, ''] : []),
    `<sub>Same task, same commit (\`${run.baseCommit.slice(0, 7)}\`)${run.testCommand ? `, judged by \`${run.testCommand}\`` : ''}${run.baseline && !run.baseline.passed && !run.baseline.error ? ', which fails before any change' : ''}. Made with [agent-arena](${HOMEPAGE}).</sub>`,
    '',
  ].join('\n');
}
