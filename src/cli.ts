#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, parseDuration } from './config.js';
import * as git from './git.js';
import { run } from './proc.js';
import { summarize, winner } from './rank.js';
import { htmlReport } from './report/html.js';
import { markdownSummary, terminalTable } from './report/text.js';
import { detectAgents, runArena } from './runner.js';
import type { ArenaRun } from './types.js';
import { TOOL_VERSION } from './version.js';

const HELP = `agent-arena ${TOOL_VERSION}
Race AI coding agents on the same task in your repo.

Usage
  agent-arena "<task>" [options]          race the agents (same as: agent-arena run)
  agent-arena doctor                       show which agents are installed
  agent-arena apply <agent> [--run <id>]   apply an agent's change from the last race to your repo
  agent-arena list                         list past races

Options for a race
  -a, --agents <ids>      comma-separated: claude,codex,opencode,cursor,gemini or your own
  -t, --test <cmd>        command that decides who passes, e.g. "npm test"
  -s, --setup <cmd>       run in each fresh worktree before the agent, e.g. "npm ci"
  -n, --runs <n>          runs per agent (default 1)
      --timeout <d>       per-agent time limit (default 20m)
      --test-timeout <d>  time limit for setup and test (default 10m)
  -m, --model <a=model>   model for one agent, repeatable: -m claude=opus -m codex=gpt-5.5
  -p, --parallel          run agents at the same time
      --full-auto         let agents run any shell command without asking (use a VM or container)
      --keep              keep the worktrees after the race
      --raw-prompt        send the task exactly as written
      --open              open the HTML report when done
  -h, --help
  -v, --version

Examples
  agent-arena "Fix the failing date parser test" --test "npm test"
  agent-arena "Add pagination to /api/users" -a claude,codex -t "pytest -q" -n 3
`;

function fail(msg: string): never {
  process.stderr.write(`agent-arena: ${msg}\n`);
  process.exit(2);
}

/** "#2" when an agent had several runs, else "". */
function o(all: ArenaRun['results'], r: ArenaRun['results'][number]): string {
  return all.filter((x) => x.agent === r.agent).length > 1 ? `#${r.run}` : '';
}

function openFile(file: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', file]]
      : process.platform === 'darwin'
        ? ['open', [file]]
        : ['xdg-open', [file]];
  void run(cmd as string, args as string[], { cwd: process.cwd() });
}

async function cmdDoctor(): Promise<void> {
  const root = await git.repoRoot(process.cwd()).catch(() => process.cwd());
  const detected = await detectAgents(loadConfig(root));
  for (const d of detected) {
    const mark = d.path ? '✔' : '✘';
    const tag = d.adapter.experimental ? ' (experimental)' : '';
    const info = d.path ? (d.version ?? d.path) : `not found (${d.adapter.bin})`;
    process.stdout.write(`${mark} ${d.adapter.id.padEnd(10)} ${d.adapter.displayName}${tag}: ${info}\n`);
  }
}

function runDirs(root: string): string[] {
  const dir = join(root, '.arena');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => existsSync(join(dir, d, 'results.json')))
    .sort();
}

function loadRun(root: string, id?: string): ArenaRun {
  const dirs = runDirs(root);
  const pick = id ?? dirs.at(-1);
  if (!pick || !dirs.includes(pick)) fail(id ? `no race "${id}" in .arena/` : 'no races yet. Run one first.');
  return JSON.parse(readFileSync(join(root, '.arena', pick, 'results.json'), 'utf8')) as ArenaRun;
}

async function cmdList(): Promise<void> {
  const root = await git.repoRoot(process.cwd());
  const dirs = runDirs(root);
  if (dirs.length === 0) return void process.stdout.write('No races yet.\n');
  for (const d of dirs) {
    const r = JSON.parse(readFileSync(join(root, '.arena', d, 'results.json'), 'utf8')) as ArenaRun;
    const w = winner(summarize(r.results));
    process.stdout.write(`${d}  ${(w ? `🏆 ${w.displayName}` : 'no winner').padEnd(18)}  ${r.task.split(/\r?\n/)[0]!.slice(0, 70)}\n`);
  }
}

async function cmdApply(agent: string | undefined, runId: string | undefined): Promise<void> {
  if (!agent) fail('which agent? e.g. agent-arena apply claude');
  const root = await git.repoRoot(process.cwd());
  const r = loadRun(root, runId);
  const candidates = r.results.filter((x) => x.agent === agent);
  if (candidates.length === 0) fail(`"${agent}" was not in race ${r.id}`);
  const best = candidates.find((x) => x.status === 'passed') ?? candidates.find((x) => x.patchFile);
  if (!best?.patchFile || !existsSync(best.patchFile)) fail(`${agent} made no changes in race ${r.id}`);
  const head = await git.headCommit(root);
  if (head !== r.baseCommit) {
    process.stderr.write(`! HEAD moved since the race (${r.baseCommit.slice(0, 7)} → ${head.slice(0, 7)}); applying with a 3-way merge.\n`);
  }
  await git.applyPatch(root, best.patchFile);
  process.stdout.write(`Applied ${best.displayName}'s change (${best.diff.filesChanged} files). Review it with: git diff\n`);
}

async function cmdRun(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      agents: { type: 'string', short: 'a' },
      test: { type: 'string', short: 't' },
      setup: { type: 'string', short: 's' },
      runs: { type: 'string', short: 'n' },
      timeout: { type: 'string' },
      'test-timeout': { type: 'string' },
      model: { type: 'string', short: 'm', multiple: true },
      parallel: { type: 'boolean', short: 'p' },
      'full-auto': { type: 'boolean' },
      keep: { type: 'boolean' },
      'raw-prompt': { type: 'boolean' },
      open: { type: 'boolean' },
    },
  });
  const task = positionals.join(' ').trim();
  if (!task) fail('give the task in quotes, e.g. agent-arena "Fix the failing test" --test "npm test"');

  const root = await git.repoRoot(process.cwd()).catch(() => fail('run this inside a git repository'));
  const config = loadConfig(root);
  const models: Record<string, string> = { ...config.models };
  for (const m of values.model ?? []) {
    const [k, ...v] = m.split('=');
    if (!k || v.length === 0) fail(`--model expects agent=model, got "${m}"`);
    models[k] = v.join('=');
  }
  const runs = Number(values.runs ?? 1);
  if (!Number.isInteger(runs) || runs < 1 || runs > 20) fail('--runs must be a whole number from 1 to 20');

  const test = values.test ?? config.test;
  if (!test) process.stdout.write('! No --test command: agents are ranked by finishing cleanly, then cost and time.\n');
  if (values['full-auto']) {
    process.stdout.write('! --full-auto: agents may run any command on this machine. Prefer a VM or container.\n');
  }
  process.stdout.write(`\n🏟  agent-arena · ${relative(process.cwd(), root) || '.'}\n   ${task.split(/\r?\n/)[0]}\n\n`);

  const { run: arena, outDir } = await runArena({
    cwd: root,
    task,
    config,
    agents: values.agents?.split(',').map((s) => s.trim()).filter(Boolean),
    test,
    setup: values.setup ?? config.setup,
    runs,
    timeoutMs: parseDuration(values.timeout ?? config.timeout, 20 * 60_000),
    testTimeoutMs: parseDuration(values['test-timeout'] ?? config.testTimeout, 10 * 60_000),
    parallel: values.parallel ?? false,
    fullAuto: values['full-auto'] ?? false,
    keepWorktrees: values.keep ?? false,
    rawPrompt: values['raw-prompt'] ?? false,
    models,
    log: (m) => process.stdout.write(`${m}\n`),
  });

  const summaries = summarize(arena.results);
  const htmlFile = join(outDir, 'report.html');
  writeFileSync(htmlFile, htmlReport(arena, summaries));
  const mdFile = join(outDir, 'results.md');
  writeFileSync(mdFile, markdownSummary(arena, summaries));

  process.stdout.write(`\n${terminalTable(summaries)}\n\n`);
  const problems = arena.results.filter((r) => r.error && r.status !== 'passed');
  for (const p of problems) {
    process.stdout.write(`! ${p.agent}${o(arena.results, p)}: ${p.error!.split(/\r?\n/)[0]}\n`);
  }
  if (problems.length) process.stdout.write('\n');
  const w = winner(summaries);
  process.stdout.write(w ? `🏆 ${w.displayName} wins.\n` : 'No agent solved it this time.\n');
  process.stdout.write(`\nReport:   ${relative(process.cwd(), htmlFile)}\nMarkdown: ${relative(process.cwd(), mdFile)}\n`);
  if (w && w.results.some((r) => r.patchFile)) process.stdout.write(`Keep it:  agent-arena apply ${w.agent}\n`);
  if (values.open) openFile(htmlFile);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') return void process.stdout.write(HELP);
  if (cmd === '-v' || cmd === '--version') return void process.stdout.write(`${TOOL_VERSION}\n`);
  if (cmd === 'doctor') return cmdDoctor();
  if (cmd === 'list') return cmdList();
  if (cmd === 'apply') {
    const { values, positionals } = parseArgs({ args: argv.slice(1), allowPositionals: true, options: { run: { type: 'string' } } });
    return cmdApply(positionals[0], values.run);
  }
  return cmdRun(cmd === 'run' ? argv.slice(1) : argv);
}

main().catch((err: Error) => fail(err.message));
