import spawn from 'cross-spawn';
import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { CommandResult } from './types.js';

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  stdin?: string;
  env?: Record<string, string>;
  /** Run through the system shell. Only for commands the user wrote (test / setup). */
  shell?: boolean;
  /** Called with every chunk of output, for live logging. */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  /** Kill the process (and everything it started) when this fires. */
  signal?: AbortSignal;
}

const MAX_CAPTURE = 20 * 1024 * 1024;

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

/** Run a program (or, with shell: true, a shell command line) and capture its output. Never throws. */
export function run(command: string, args: string[], opts: RunOptions): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let child: ChildProcess;
    const spawnOpts = {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      // A process group lets us kill the agent and everything it started on timeout.
      detached: process.platform !== 'win32',
      windowsHide: true,
    };
    if (opts.signal?.aborted) {
      resolve({ exitCode: null, timedOut: false, durationMs: 0, stdout: '', stderr: 'stopped before it started' });
      return;
    }
    try {
      child = opts.shell
        ? nodeSpawn(command, { ...spawnOpts, shell: true })
        : spawn(command, args, spawnOpts);
    } catch (err) {
      resolve({ exitCode: null, timedOut: false, durationMs: 0, stdout: '', stderr: String(err) });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (stdout.length < MAX_CAPTURE) stdout += d;
      opts.onOutput?.(d, 'stdout');
    });
    child.stderr?.on('data', (d: string) => {
      if (stderr.length < MAX_CAPTURE) stderr += d;
      opts.onOutput?.(d, 'stderr');
    });

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, opts.timeoutMs)
      : undefined;

    const onAbort = () => killTree(child);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (exitCode: number | null, extraErr = '') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        stdout,
        stderr: stderr + extraErr,
      });
    };

    child.on('error', (err) => finish(null, `\n${err.message}`));
    child.on('close', (code) => finish(code));

    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
      else child.stdin.end();
    }
  });
}

/** Find an executable on PATH, honouring PATHEXT on Windows. */
export function which(bin: string): string | undefined {
  const exts =
    process.platform === 'win32'
      ? ['', ...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').map((e) => e.toLowerCase())]
      : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        /* unreadable PATH entry */
      }
    }
  }
  return undefined;
}
