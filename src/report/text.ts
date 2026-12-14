import type { AgentSummary } from '../rank.js';
import type { ArenaRun } from '../types.js';
import { HOMEPAGE } from '../version.js';
import { fmtCost, fmtDuration, fmtTokens, medal } from './format.js';

function resultCell(s: AgentSummary): string {
  if (s.skipped) return 'not installed';
  if (s.hasTests) return s.runs > 1 ? `${s.passes}/${s.runs} pass` : s.passes ? '✅ pass' : `❌ ${s.results[0]!.status}`;
  const r = s.results[0]!;
  return s.runs > 1 ? `${s.completed}/${s.runs} done` : r.status === 'done' ? '✔ done' : `❌ ${r.status}`;
}

function rows(summaries: AgentSummary[]): string[][] {
  return summaries.map((s) => [
    medal(s.rank),
    s.displayName,
    resultCell(s),
    fmtDuration(s.medianMs),
    fmtCost(s.avgCostUsd),
    fmtTokens(s.avgTokens),
    s.skipped ? '—' : `±${Math.round(s.avgLinesChanged)}`,
  ]);
}

const HEAD = ['', 'Agent', 'Result', 'Time', 'Cost', 'Tokens', 'Lines'];

/** Width as a terminal shows it: emoji take two columns. */
function width(s: string): number {
  let w = 0;
  for (const ch of s) w += /\p{Extended_Pictographic}/u.test(ch) ? 2 : ch === '️' ? 0 : 1;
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
    `<sub>Same task, same commit (\`${run.baseCommit.slice(0, 7)}\`)${run.testCommand ? `, judged by \`${run.testCommand}\`` : ''}. Made with [agent-arena](${HOMEPAGE}).</sub>`,
    '',
  ].join('\n');
}
