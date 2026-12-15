import { existsSync, readFileSync } from 'node:fs';
import type { AgentSummary } from '../rank.js';
import { winner } from '../rank.js';
import type { AgentRunResult, ArenaRun } from '../types.js';
import { HOMEPAGE } from '../version.js';
import { fmtCost, fmtDuration, fmtTokens, medal } from './format.js';

const MAX_PATCH = 150_000;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function diffHtml(patch: string): string {
  const body = patch.length > MAX_PATCH ? `${patch.slice(0, MAX_PATCH)}\n… (truncated, see the .patch file)` : patch;
  return body
    .split('\n')
    .map((l) => {
      const cls =
        l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ')
          ? 'meta'
          : l.startsWith('@@')
            ? 'hunk'
            : l.startsWith('+')
              ? 'add'
              : l.startsWith('-')
                ? 'del'
                : '';
      return `<span class="${cls}">${esc(l) || ' '}</span>`;
    })
    .join('\n');
}

const STATUS_LABEL: Record<AgentRunResult['status'], string> = {
  passed: 'Tests pass',
  failed: 'Tests fail',
  done: 'Finished',
  error: 'Error',
  timeout: 'Timed out',
  skipped: 'Not installed',
};

function bar(value: number | undefined, max: number, cls: string): string {
  if (value === undefined || max <= 0) return '<div class="bar empty"></div>';
  const pct = Math.max(3, Math.round((value / max) * 100));
  return `<div class="bar"><i class="${cls}" style="width:${pct}%"></i></div>`;
}

function runDetail(r: AgentRunResult, multi: boolean): string {
  const patch = r.patchFile && existsSync(r.patchFile) ? readFileSync(r.patchFile, 'utf8') : '';
  const parts: string[] = [];
  if (multi) parts.push(`<h4>Run ${r.run} · <span class="st ${r.status}">${STATUS_LABEL[r.status]}</span> · ${fmtDuration(r.durationMs)} · ${fmtCost(r.usage.costUsd)}</h4>`);
  if (r.error) parts.push(`<p class="err">${esc(r.error)}</p>`);
  if (r.testEdits) {
    const edits = r.testEdits.patchFile && existsSync(r.testEdits.patchFile) ? readFileSync(r.testEdits.patchFile, 'utf8') : '';
    parts.push(
      `<p class="warn">⚠ Edited existing test files: ${r.testEdits.files.map((f) => `<code>${esc(f)}</code>`).join(' ')}. ${
        r.testEdits.reverted ? 'Those edits were reverted before judging, and are not in the patch below.' : 'Judged with those edits (--allow-test-edits).'
      }</p>`,
    );
    if (edits) parts.push(`<details><summary>Test edits (reverted)</summary><pre class="diff">${diffHtml(edits)}</pre></details>`);
  }
  if (r.usage.summary) parts.push(`<blockquote>${esc(r.usage.summary)}</blockquote>`);
  if (r.diff.files.length) {
    parts.push(`<p class="files">${r.diff.files.map((f) => `<code>${esc(f)}</code>`).join(' ')}</p>`);
  }
  if (patch) {
    parts.push(
      `<details><summary>Diff <span class="add">+${r.diff.insertions}</span> <span class="del">−${r.diff.deletions}</span></summary><pre class="diff">${diffHtml(patch)}</pre></details>`,
    );
  } else if (r.status !== 'skipped') {
    parts.push('<p class="muted">No changes.</p>');
  }
  if (r.test) {
    parts.push(
      `<details><summary>Test output · exit ${r.test.exitCode ?? '—'}${r.test.timedOut ? ' (timed out)' : ''} · ${fmtDuration(r.test.durationMs)}</summary><pre>${esc(r.test.outputTail || '(no output)')}</pre></details>`,
    );
  }
  return parts.join('\n');
}

function card(s: AgentSummary): string {
  const first = s.results[0]!;
  const status = s.skipped ? 'skipped' : s.runs > 1 ? (s.passes === s.runs ? 'passed' : s.passes ? 'failed' : first.status) : first.status;
  const label = s.runs > 1 && s.hasTests ? `${s.passes}/${s.runs} runs pass` : STATUS_LABEL[status];
  return `<section class="card ${s.rank === 1 && !s.skipped ? 'win' : ''}" id="${esc(s.agent)}">
  <header>
    <span class="medal">${medal(s.rank)}</span>
    <div><h3>${esc(s.displayName)}</h3>${[s.model, s.version].filter(Boolean).length ? `<span class="muted ver">${esc([s.model, s.version].filter(Boolean).join(' · '))}</span>` : ''}</div>
    <span class="st ${status}">${esc(label)}</span>
  </header>
  <dl class="metrics">
    <div><dt>Time</dt><dd>${fmtDuration(s.medianMs)}</dd></div>
    <div><dt>Cost</dt><dd>${fmtCost(s.avgCostUsd)}</dd></div>
    <div><dt>Tokens</dt><dd>${fmtTokens(s.avgTokens)}</dd></div>
    <div><dt>Lines changed</dt><dd>${s.skipped ? '—' : Math.round(s.avgLinesChanged)}</dd></div>
    <div><dt>Steps</dt><dd>${s.avgActions === undefined ? '—' : Math.round(s.avgActions)}</dd></div>
  </dl>
  ${s.results.map((r) => runDetail(r, s.runs > 1)).join('\n<hr>\n')}
</section>`;
}

export function htmlReport(run: ArenaRun, summaries: AgentSummary[]): string {
  const ran = summaries.filter((s) => !s.skipped);
  const maxMs = Math.max(0, ...ran.map((s) => s.medianMs));
  const maxCost = Math.max(0, ...ran.map((s) => s.avgCostUsd ?? 0));
  const maxTok = Math.max(0, ...ran.map((s) => s.avgTokens ?? 0));
  const w = winner(summaries);
  const headline = w
    ? `${esc(w.displayName)} wins`
    : ran.length
      ? 'No agent solved it'
      : 'No agents ran';
  const sub = w
    ? [
        w.hasTests ? (w.runs > 1 ? `${w.passes}/${w.runs} runs passed the tests` : 'passed the tests') : 'finished cleanly',
        `in ${fmtDuration(w.medianMs)}`,
        w.avgCostUsd !== undefined ? `for ${fmtCost(w.avgCostUsd)}` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : run.testCommand
      ? `None of the agents made \`${esc(run.testCommand)}\` pass.`
      : '';

  const rowsHtml = summaries
    .map(
      (s) => `<tr class="${s.skipped ? 'skip' : ''}">
  <td class="rank">${medal(s.rank)}</td>
  <td><a href="#${esc(s.agent)}">${esc(s.displayName)}</a>${s.model ? `<div class="muted ver">${esc(s.model)}</div>` : ''}</td>
  <td><span class="st ${s.skipped ? 'skipped' : s.results[0]!.status}">${s.skipped ? 'Not installed' : s.runs > 1 && s.hasTests ? `${s.passes}/${s.runs}` : STATUS_LABEL[s.results[0]!.status]}</span></td>
  <td><div class="num">${fmtDuration(s.medianMs)}</div>${s.skipped ? '' : bar(s.medianMs, maxMs, 'time')}</td>
  <td><div class="num">${fmtCost(s.avgCostUsd)}</div>${s.skipped ? '' : bar(s.avgCostUsd, maxCost, 'cost')}</td>
  <td><div class="num">${fmtTokens(s.avgTokens)}</div>${s.skipped ? '' : bar(s.avgTokens, maxTok, 'tok')}</td>
</tr>`,
    )
    .join('\n');

  const date = new Date(run.startedAt);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent-arena · ${esc(run.repoName)} · ${esc(w ? `${w.displayName} wins` : 'results')}</title>
<style>
:root{--bg:#f7f7f5;--panel:#fff;--ink:#16181d;--muted:#6b7080;--line:#e4e4e0;--accent:#5b4cf0;--ok:#16833a;--okbg:#e6f6ea;--bad:#c2341f;--badbg:#fdecea;--warn:#a05e00;--warnbg:#fff3dc;--gold:#c89b1d;
--time:#5b4cf0;--cost:#0f8f7a;--tok:#c1661a;--code:#f2f2ef;--add:#e6f6ea;--del:#fdecea}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--panel:#171a20;--ink:#e8e9ec;--muted:#9097a6;--line:#2a2e37;--accent:#8f84ff;--ok:#5fd17f;--okbg:#14301d;--bad:#ff7a66;--badbg:#3a1712;--warn:#f2b54c;--warnbg:#36280e;--code:#12141a;--add:#13301c;--del:#3a1712;--time:#8f84ff;--cost:#3cc9b0;--tok:#f09a4e}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:980px;margin:0 auto;padding:40px 20px 64px}
.eyebrow{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);font-weight:700}
h1{font-size:40px;line-height:1.1;margin:8px 0 6px;letter-spacing:-.02em}
h1 .trophy{margin-right:10px}
.sub{color:var(--muted);font-size:17px;margin:0 0 24px}
.task{background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;padding:14px 18px;margin:0 0 12px;white-space:pre-wrap}
.meta{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--muted);font-size:13px;margin-bottom:28px}
.meta code{color:var(--ink)}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
th,td{padding:12px 14px;text-align:left;border-bottom:1px solid var(--line);vertical-align:middle}
th{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600}
tr:last-child td{border-bottom:0}
tr.skip{opacity:.5}
td.rank{font-size:20px;width:48px}
td a{color:var(--ink);font-weight:600;text-decoration:none}
td a:hover{text-decoration:underline}
.num{font-variant-numeric:tabular-nums;font-weight:600}
.bar{height:5px;background:var(--line);border-radius:3px;margin-top:5px;min-width:80px}
.bar i{display:block;height:100%;border-radius:3px}
.bar i.time{background:var(--time)}.bar i.cost{background:var(--cost)}.bar i.tok{background:var(--tok)}
.bar.empty{background:transparent}
.st{display:inline-block;font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap}
.st.passed,.st.done{background:var(--okbg);color:var(--ok)}
.st.failed,.st.error{background:var(--badbg);color:var(--bad)}
.st.timeout{background:var(--warnbg);color:var(--warn)}
.st.skipped{background:var(--line);color:var(--muted)}
h2{font-size:20px;margin:40px 0 14px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-bottom:16px}
.card.win{border-color:var(--gold);box-shadow:0 0 0 1px var(--gold)}
.card header{display:flex;align-items:center;gap:12px}
.card header>div{flex:1}
.card h3{margin:0;font-size:18px}
.medal{font-size:26px;min-width:34px}
.ver{font-size:12px}
.metrics{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:16px 0}
.metrics div{background:var(--bg);border-radius:8px;padding:8px 12px}
dt{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
dd{margin:0;font-weight:700;font-variant-numeric:tabular-nums;font-size:17px}
blockquote{margin:12px 0;padding:10px 14px;background:var(--bg);border-radius:8px;color:var(--ink);white-space:pre-wrap;font-size:14px}
h4{margin:14px 0 6px;font-size:14px}
.files{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
code{font:12.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);padding:1px 6px;border-radius:4px}
details{margin:8px 0;border:1px solid var(--line);border-radius:8px}
summary{cursor:pointer;padding:8px 12px;font-weight:600;font-size:14px}
pre{margin:0;padding:12px;overflow:auto;max-height:520px;background:var(--code);font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;border-top:1px solid var(--line);border-radius:0 0 8px 8px}
pre.diff span{display:block}
pre.diff .add,summary .add{background:var(--add);color:var(--ok)}
pre.diff .del,summary .del{background:var(--del);color:var(--bad)}
summary .add,summary .del{background:none;font-weight:700}
pre.diff .hunk{color:var(--accent)}
pre.diff .meta{color:var(--muted);font-weight:600}
.err{color:var(--bad);white-space:pre-wrap;font-size:14px}
.warn{background:var(--warnbg);color:var(--warn);border-radius:8px;padding:8px 12px;font-size:14px}
.banner{background:var(--warnbg);color:var(--warn);border-radius:10px;padding:10px 14px;margin:0 0 16px;font-weight:600}
.muted{color:var(--muted)}
hr{border:0;border-top:1px solid var(--line);margin:16px 0}
footer{margin-top:48px;color:var(--muted);font-size:13px;text-align:center}
footer a{color:var(--accent)}
@media (max-width:640px){h1{font-size:30px}.metrics{grid-template-columns:repeat(2,1fr)}th:nth-child(6),td:nth-child(6){display:none}}
</style>
</head>
<body>
<main>
  <div class="eyebrow">agent-arena · ${esc(run.repoName)}</div>
  <h1>${w ? '<span class="trophy">🏆</span>' : ''}${headline}</h1>
  <p class="sub">${sub}</p>
  <div class="task">${esc(run.task)}</div>
  <div class="meta">
    <span>Commit <code>${esc(run.baseCommit.slice(0, 10))}</code></span>
    ${run.testCommand ? `<span>Judged by <code>${esc(run.testCommand)}</code></span>` : '<span>No test command: ranked by clean finish, cost, time</span>'}
    <span>${esc(date.toUTCString())}</span>
    <span>${run.fullAuto ? 'Full-auto permissions' : 'Default (safe) permissions'}</span>
    ${run.baseline ? `<span>Baseline: ${run.baseline.error ? 'could not run' : run.baseline.passed ? '<b>already passes</b>' : 'fails before any change ✓'}</span>` : ''}
    ${run.protectTests ? '<span>Edits to existing tests reverted before judging</span>' : ''}
  </div>
  ${run.aborted ? '<p class="banner">Stopped early with Ctrl+C: these results are partial.</p>' : ''}
  ${run.baseline?.passed ? `<p class="banner">The test already passed before any agent touched the code, so it can't tell the agents apart.</p>` : ''}
  <table>
    <thead><tr><th></th><th>Agent</th><th>Result</th><th>Time</th><th>Cost</th><th>Tokens</th></tr></thead>
    <tbody>
${rowsHtml}
    </tbody>
  </table>
  <h2>Details</h2>
  ${summaries.map(card).join('\n')}
  <footer>Same task, same commit, isolated git worktrees. Made with <a href="${HOMEPAGE}">agent-arena</a> v${esc(run.tool.version)}.</footer>
</main>
</body>
</html>
`;
}
