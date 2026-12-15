import { closeSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { allAdapters, BUILTIN_ADAPTERS } from './adapters/index.js';
import type { ArenaConfig } from './config.js';
import { isTestFile } from './detect.js';
import * as git from './git.js';
import type { JobUpdate } from './live.js';
import { run, which } from './proc.js';
import type { AgentAdapter, AgentRunResult, ArenaRun, TestResult } from './types.js';
import { TOOL_NAME, TOOL_VERSION } from './version.js';

/** Appended to every task, identically for every agent, so none of them stops to ask a question. */
export const HEADLESS_NOTE =
  '\n\n(You are running non-interactively as part of an automated comparison. Do not ask questions; make the change directly in this repository. Do not commit.)';

/** The task as every agent sees it: the same words for all of them. */
export function buildPrompt(task: string, test: string | undefined, raw: boolean): string {
  if (raw) return task;
  const judge = test ? `\n\nYour change will be checked by running \`${test}\` in the repository root. You may run it yourself.` : '';
  return task + judge + HEADLESS_NOTE;
}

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
  /** Revert agents' edits to existing test files before judging. Default true. */
  protectTests?: boolean;
  /** Run the test on the untouched commit first. Default true when there is a test. */
  baseline?: boolean;
  /** Stops every agent and cleans up; results so far are still written. */
  signal?: AbortSignal;
  log: (msg: string) => void;
  /** Live progress for one agent run, keyed by its label ("claude", or "claude#2" with several runs). */
  onUpdate?: (label: string, u: JobUpdate) => void;
  onBaseline?: (b: NonNullable<ArenaRun['baseline']>) => void;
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

/** Which agents race: the ones asked for, else the config's, else every installed built-in. */
export function pickAgents(detected: Detected[], asked: string[] | undefined, config: ArenaConfig): string[] {
  const builtinIds = new Set(BUILTIN_ADAPTERS.map((a) => a.id));
  return (
    asked ??
    config.agents ??
    detected.filter((d) => d.path && builtinIds.has(d.adapter.id) && !config.customAgents?.[d.adapter.id]).map((d) => d.adapter.id)
  );
}

function stamp(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, '').replace(/:/g, '-');
}

function tail(s: string, lines = 40): string {
  return s.split(/\r?\n/).slice(-lines).join('\n').trim();
}

const STOPPED = 'stopped with Ctrl+C';

/** Run every selected agent on the same task from the same commit, then test and diff each result. */
export async function runArena(o: RunArenaOptions): Promise<{ run: ArenaRun; outDir: string }> {
  const root = await git.repoRoot(o.cwd);
  const base = await git.headCommit(root);
  if (await git.isDirty(root)) {
    o.log('! You have uncommitted changes. Agents start from the last commit, so those changes are not included.');
  }
  await git.excludeArenaDir(root);
  const protectTests = o.protectTests ?? true;

  const startedAt = new Date();
  const id = stamp(startedAt);
  const outDir = join(root, '.arena', id);
  mkdirSync(outDir, { recursive: true });
  const wtRoot = join(tmpdir(), 'agent-arena', `${basename(root)}-${id}`);

  const detected = await detectAgents(o.config);
  const byId = new Map(detected.map((d) => [d.adapter.id, d]));
  const wanted = pickAgents(detected, o.agents, o.config);
  if (wanted.length === 0) {
    throw new Error('no agents found on PATH. Install one (claude, codex, opencode, cursor-agent, gemini) or pass --agents.');
  }
  for (const id of wanted) {
    if (!byId.has(id)) throw new Error(`unknown agent "${id}". Known: ${[...byId.keys()].join(', ')}. Add others in arena.config.json.`);
  }

  const prompt = buildPrompt(o.task, o.test, o.rawPrompt);
  const jobs: { d: Detected; n: number; label: string; fileBase: string }[] = [];
  for (const id of wanted) {
    for (let n = 1; n <= o.runs; n++) {
      jobs.push({
        d: byId.get(id)!,
        n,
        label: o.runs > 1 ? `${id}#${n}` : id,
        fileBase: o.runs > 1 ? `${id}-${n}` : id,
      });
    }
  }

  /** Setup (if any) and then the test command, in a worktree. */
  const judge = async (wt: string): Promise<TestResult> => {
    const t = await run(o.test!, [], { cwd: wt, shell: true, timeoutMs: o.testTimeoutMs, signal: o.signal });
    return {
      passed: t.exitCode === 0 && !t.timedOut,
      exitCode: t.exitCode,
      durationMs: t.durationMs,
      outputTail: tail(t.stdout + (t.stderr ? `\n${t.stderr}` : '')),
      timedOut: t.timedOut,
    };
  };
  const setup = async (wt: string): Promise<string | undefined> => {
    if (!o.setup) return undefined;
    const s = await run(o.setup, [], { cwd: wt, shell: true, timeoutMs: o.testTimeoutMs, signal: o.signal });
    if (s.exitCode === 0) return undefined;
    return `setup command failed (${s.timedOut ? 'timed out' : `exit ${s.exitCode}`})\n${tail(s.stdout + s.stderr, 20)}`;
  };

  // The test on the untouched commit: if it already passes, the race can't tell agents apart.
  const runBaseline = async (): Promise<NonNullable<ArenaRun['baseline']>> => {
    const wt = join(wtRoot, '_baseline');
    try {
      await git.addWorktree(root, wt, base);
      const err = await setup(wt);
      if (err) return { passed: false, exitCode: null, durationMs: 0, outputTail: '', timedOut: false, error: err };
      return await judge(wt);
    } catch (e) {
      return { passed: false, exitCode: null, durationMs: 0, outputTail: '', timedOut: false, error: (e as Error).message };
    } finally {
      if (!o.keepWorktrees) await git.removeWorktree(root, wt).catch(() => {});
    }
  };
  const baselineP = o.test && (o.baseline ?? true) ? runBaseline() : undefined;
  void baselineP?.then((b) => o.onBaseline?.(b));

  const runJob = async ({ d, n, label, fileBase }: (typeof jobs)[number]): Promise<AgentRunResult> => {
    const { adapter } = d;
    const update = (u: JobUpdate) => o.onUpdate?.(label, u);
    const result: AgentRunResult = {
      agent: adapter.id,
      displayName: adapter.displayName,
      version: d.version,
      model: o.models[adapter.id] ?? adapter.defaultModel?.(),
      run: n,
      status: 'skipped',
      durationMs: 0,
      usage: {},
      agentExitCode: null,
      diff: { filesChanged: 0, insertions: 0, deletions: 0, files: [] },
    };
    if (!d.path) {
      result.error = `${adapter.bin} is not installed or not on PATH`;
      update({ status: 'skipped' });
      return result;
    }
    if (o.signal?.aborted) {
      result.status = 'error';
      result.error = STOPPED;
      update({ status: 'error' });
      return result;
    }

    const wt = join(wtRoot, fileBase);
    const logFile = join(outDir, `${fileBase}.log`);
    let fd: number | undefined;
    try {
      await git.addWorktree(root, wt, base);

      if (o.setup) {
        update({ phase: 'setup' });
        const err = await setup(wt);
        if (err) {
          result.status = 'error';
          result.error = o.signal?.aborted ? STOPPED : err;
          return result;
        }
      }

      update({ phase: 'working' });
      const inv = adapter.build({ prompt, cwd: wt, model: o.models[adapter.id], fullAuto: o.fullAuto, testCommand: o.test });
      // Written as the agent goes, so a long run can be followed with `tail -f`.
      fd = openSync(logFile, 'w');
      writeSync(fd, `$ ${adapter.bin} ${inv.args.map((a) => (a === prompt ? '<prompt>' : a)).join(' ')}\n\n`);
      result.logFile = logFile;
      let pending = '';
      const r = await run(adapter.bin, inv.args, {
        cwd: wt,
        stdin: inv.stdin,
        env: inv.env,
        timeoutMs: o.timeoutMs,
        signal: o.signal,
        onOutput: (chunk, stream) => {
          if (fd !== undefined) writeSync(fd, chunk);
          if (stream !== 'stdout' || !adapter.activity) return;
          pending += chunk;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const what = adapter.activity(line.trim(), wt);
            if (what) update({ activity: what });
          }
        },
      });
      writeSync(fd, `\n\nexit: ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}  time: ${(r.durationMs / 1000).toFixed(1)}s\n`);
      result.durationMs = r.durationMs;
      result.agentExitCode = r.exitCode;
      result.usage = adapter.parse(r.stdout);
      if (result.usage.model) result.model = result.usage.model;

      if (o.signal?.aborted) {
        result.status = 'error';
        result.error = STOPPED;
        return result;
      }
      if (r.exitCode === null && !r.timedOut) {
        result.status = 'error';
        result.error = `could not start ${adapter.bin}: ${r.stderr.trim()}`;
        return result;
      }

      // Edits to the judge don't count: put existing test files back before testing.
      const touched = (await git.changedExistingFiles(wt, base)).filter((f) => isTestFile(f, o.test));
      if (touched.length) {
        result.testEdits = { files: touched, reverted: protectTests && Boolean(o.test) };
        if (result.testEdits.reverted) {
          result.testEdits.patchFile = join(outDir, `${fileBase}.test-edits.patch`);
          writeFileSync(result.testEdits.patchFile, await git.diffOf(wt, base, touched));
          await git.restoreFiles(wt, base, touched);
        }
      }

      const { patch, stat } = await git.collectDiff(wt, base);
      result.diff = stat;
      if (patch.trim()) {
        result.patchFile = join(outDir, `${fileBase}.patch`);
        writeFileSync(result.patchFile, patch);
      }

      if (o.test) {
        update({ phase: 'testing' });
        result.test = await judge(wt);
        if (o.signal?.aborted) {
          result.status = 'error';
          result.error = STOPPED;
          return result;
        }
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
      result.error = o.signal?.aborted ? STOPPED : (err as Error).message;
      return result;
    } finally {
      if (fd !== undefined) closeSync(fd);
      update({ status: result.status, durationMs: result.durationMs });
      if (!o.keepWorktrees) await git.removeWorktree(root, wt).catch(() => {});
    }
  };

  const results: AgentRunResult[] = [];
  if (o.parallel) {
    results.push(...(await Promise.all(jobs.map(runJob))));
  } else {
    for (const j of jobs) results.push(await runJob(j));
  }
  const baseline = await baselineP;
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
    protectTests: protectTests && Boolean(o.test),
    baseline,
    aborted: o.signal?.aborted || undefined,
    results,
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
  };
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(arena, null, 2));
  return { run: arena, outDir };
}
