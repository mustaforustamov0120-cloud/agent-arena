import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { allAdapters, BUILTIN_ADAPTERS } from './adapters/index.js';
import type { ArenaConfig } from './config.js';
import * as git from './git.js';
import { run, which } from './proc.js';
import type { AgentAdapter, AgentRunResult, ArenaRun } from './types.js';
import { TOOL_NAME, TOOL_VERSION } from './version.js';

/** Appended to every task, identically for every agent, so none of them stops to ask a question. */
export const HEADLESS_NOTE =
  '\n\n(You are running non-interactively as part of an automated comparison. Do not ask questions; make the change directly in this repository. Do not commit.)';

export interface RunArenaOptions {
  cwd: string;
  task: string;
  config: ArenaConfig;
  agents?: string[];
  test?: string;
  setup?: string;
  runs: number;
  timeoutMs: number;
  testTimeoutMs: number;
  parallel: boolean;
  fullAuto: boolean;
  keepWorktrees: boolean;
  rawPrompt: boolean;
  models: Record<string, string>;
  log: (msg: string) => void;
}

export interface Detected {
  adapter: AgentAdapter;
  path?: string;
  version?: string;
}

export async function detectAgents(config: ArenaConfig): Promise<Detected[]> {
  const adapters = allAdapters(config.customAgents);
  return Promise.all(
    adapters.map(async (adapter) => {
      const path = which(adapter.bin);
      if (!path || adapter.versionArgs === false) return { adapter, path };
      const v = await run(adapter.bin, adapter.versionArgs ?? ['--version'], { cwd: process.cwd(), timeoutMs: 15_000 });
      const line = (v.stdout || v.stderr).trim().split(/\r?\n/)[0];
      return { adapter, path, version: v.exitCode === 0 && line ? line.slice(0, 80) : undefined };
    }),
  );
}

function stamp(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, '').replace(/:/g, '-');
}

function tail(s: string, lines = 40): string {
  return s.split(/\r?\n/).slice(-lines).join('\n').trim();
}

/** Run every selected agent on the same task from the same commit, then test and diff each result. */
export async function runArena(o: RunArenaOptions): Promise<{ run: ArenaRun; outDir: string }> {
  const root = await git.repoRoot(o.cwd);
  const base = await git.headCommit(root);
  if (await git.isDirty(root)) {
    o.log('! You have uncommitted changes. Agents start from the last commit, so those changes are not included.');
  }
  await git.excludeArenaDir(root);

  const startedAt = new Date();
  const id = stamp(startedAt);
  const outDir = join(root, '.arena', id);
  mkdirSync(outDir, { recursive: true });
  const wtRoot = join(tmpdir(), 'agent-arena', `${basename(root)}-${id}`);

  const detected = await detectAgents(o.config);
  const byId = new Map(detected.map((d) => [d.adapter.id, d]));
  // Default: every built-in agent that is installed. Custom agents race only when named.
  const builtinIds = new Set(BUILTIN_ADAPTERS.map((a) => a.id));
  const wanted =
    o.agents ??
    o.config.agents ??
    detected.filter((d) => d.path && builtinIds.has(d.adapter.id) && !o.config.customAgents?.[d.adapter.id]).map((d) => d.adapter.id);
  if (wanted.length === 0) {
    throw new Error('no agents found on PATH. Install one (claude, codex, opencode, cursor-agent, gemini) or pass --agents.');
  }
  for (const id of wanted) {
    if (!byId.has(id)) throw new Error(`unknown agent "${id}". Known: ${[...byId.keys()].join(', ')}. Add others in arena.config.json.`);
  }

  const prompt = o.rawPrompt ? o.task : o.task + HEADLESS_NOTE;
  const jobs: { d: Detected; n: number }[] = [];
  for (const id of wanted) for (let n = 1; n <= o.runs; n++) jobs.push({ d: byId.get(id)!, n });

  const runJob = async ({ d, n }: { d: Detected; n: number }): Promise<AgentRunResult> => {
    const { adapter } = d;
    const label = o.runs > 1 ? `${adapter.id}#${n}` : adapter.id;
    const fileBase = o.runs > 1 ? `${adapter.id}-${n}` : adapter.id;
    const result: AgentRunResult = {
      agent: adapter.id,
      displayName: adapter.displayName,
      version: d.version,
      run: n,
      status: 'skipped',
      durationMs: 0,
      usage: {},
      agentExitCode: null,
      diff: { filesChanged: 0, insertions: 0, deletions: 0, files: [] },
    };
    if (!d.path) {
      result.error = `${adapter.bin} is not installed or not on PATH`;
      o.log(`- ${label}: skipped (${result.error})`);
      return result;
    }

    const wt = join(wtRoot, fileBase);
    try {
      await git.addWorktree(root, wt, base);

      if (o.setup) {
        o.log(`  ${label}: setup…`);
        const s = await run(o.setup, [], { cwd: wt, shell: true, timeoutMs: o.testTimeoutMs });
        if (s.exitCode !== 0) {
          result.status = 'error';
          result.error = `setup command failed (exit ${s.exitCode})\n${tail(s.stdout + s.stderr, 20)}`;
          return result;
        }
      }

      o.log(`> ${label}: working…`);
      const inv = adapter.build({ prompt, cwd: wt, model: o.models[adapter.id], fullAuto: o.fullAuto });
      const r = await run(adapter.bin, inv.args, { cwd: wt, stdin: inv.stdin, env: inv.env, timeoutMs: o.timeoutMs });
      result.durationMs = r.durationMs;
      result.agentExitCode = r.exitCode;
      result.usage = adapter.parse(r.stdout);

      const logFile = join(outDir, `${fileBase}.log`);
      writeFileSync(
        logFile,
        `$ ${adapter.bin} ${inv.args.map((a) => (a === prompt ? '<prompt>' : a)).join(' ')}\n` +
          `exit: ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}  time: ${(r.durationMs / 1000).toFixed(1)}s\n\n` +
          `--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}\n`,
      );
      result.logFile = logFile;

      if (r.exitCode === null && !r.timedOut) {
        result.status = 'error';
        result.error = `could not start ${adapter.bin}: ${r.stderr.trim()}`;
        return result;
      }

      const { patch, stat } = await git.collectDiff(wt, base);
      result.diff = stat;
      if (patch.trim()) {
        result.patchFile = join(outDir, `${fileBase}.patch`);
        writeFileSync(result.patchFile, patch);
      }

      if (o.test) {
        o.log(`  ${label}: testing…`);
        const t = await run(o.test, [], { cwd: wt, shell: true, timeoutMs: o.testTimeoutMs });
        result.test = {
          passed: t.exitCode === 0 && !t.timedOut,
          exitCode: t.exitCode,
          durationMs: t.durationMs,
          outputTail: tail(t.stdout + (t.stderr ? `\n${t.stderr}` : '')),
          timedOut: t.timedOut,
        };
      }

      const agentFailed = r.exitCode !== 0 || result.usage.reportedError === true;
      if (r.timedOut) {
        result.status = 'timeout';
        result.error = `agent did not finish within ${Math.round(o.timeoutMs / 1000)}s`;
      } else if (agentFailed && stat.filesChanged === 0) {
        // The agent never got going (bad model, not logged in, crash). Say so instead of "tests fail".
        result.status = 'error';
        result.error = result.usage.errorMessage ?? `agent exited with code ${r.exitCode} without changing anything (see ${fileBase}.log)`;
      } else if (result.test) {
        result.status = result.test.passed ? 'passed' : 'failed';
      } else if (agentFailed) {
        result.status = 'error';
        result.error = result.usage.errorMessage ?? `agent exited with code ${r.exitCode}`;
      } else {
        result.status = 'done';
      }
      return result;
    } catch (err) {
      result.status = 'error';
      result.error = (err as Error).message;
      return result;
    } finally {
      const secs = (result.durationMs / 1000).toFixed(1);
      if (result.status !== 'skipped') o.log(`  ${label}: ${result.status} in ${secs}s`);
      if (!o.keepWorktrees) await git.removeWorktree(root, wt).catch(() => {});
    }
  };

  const results: AgentRunResult[] = [];
  if (o.parallel) {
    results.push(...(await Promise.all(jobs.map(runJob))));
  } else {
    for (const j of jobs) results.push(await runJob(j));
  }
  if (!o.keepWorktrees) rmSync(wtRoot, { recursive: true, force: true });

  const arena: ArenaRun = {
    id,
    task: o.task,
    repo: root,
    repoName: basename(root),
    baseCommit: base,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    testCommand: o.test,
    setupCommand: o.setup,
    fullAuto: o.fullAuto,
    results,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
  };
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(arena, null, 2));
  return { run: arena, outDir };
}
