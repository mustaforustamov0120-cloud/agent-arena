import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { run } from './proc.js';
import type { DiffStat } from './types.js';

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run('git', args, { cwd });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await git(cwd, 'rev-parse', '--show-toplevel')).trim();
}

export async function headCommit(cwd: string): Promise<string> {
  return (await git(cwd, 'rev-parse', 'HEAD')).trim();
}

export async function isDirty(cwd: string): Promise<boolean> {
  return (await git(cwd, 'status', '--porcelain')).trim().length > 0;
}

/** Keep .arena/ out of `git status` without touching the user's .gitignore. */
export async function excludeArenaDir(root: string): Promise<void> {
  const gitDir = (await git(root, 'rev-parse', '--git-common-dir')).trim();
  const excludeFile = join(isAbsolute(gitDir) ? gitDir : join(root, gitDir), 'info', 'exclude');
  const existing = existsSync(excludeFile) ? readFileSync(excludeFile, 'utf8') : '';
  if (existing.split(/\r?\n/).includes('.arena/')) return;
  mkdirSync(dirname(excludeFile), { recursive: true });
  appendFileSync(excludeFile, `${existing.endsWith('\n') || existing === '' ? '' : '\n'}.arena/\n`);
}

export async function addWorktree(root: string, path: string, commit: string): Promise<void> {
  await git(root, 'worktree', 'add', '--detach', '--force', path, commit);
}

export async function removeWorktree(root: string, path: string): Promise<void> {
  await run('git', ['worktree', 'remove', '--force', path], { cwd: root });
  await run('git', ['worktree', 'prune'], { cwd: root });
}

/**
 * Files that existed at the base commit and that the agent modified or deleted (renames count as
 * the old path being deleted). New files are not listed. Stages the agent's work as a side effect.
 */
export async function changedExistingFiles(worktree: string, base: string): Promise<string[]> {
  await git(worktree, 'add', '-A');
  const out = await git(worktree, 'diff', '--cached', '--name-status', '--no-renames', base);
  const files: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^([MDT])\t(.+)$/.exec(line);
    if (m) files.push(m[2]!);
  }
  return files;
}

/** The staged diff of just these files against the base commit. */
export async function diffOf(worktree: string, base: string, files: string[]): Promise<string> {
  return git(worktree, 'diff', '--cached', '--binary', base, '--', ...files);
}

/** Put these files back exactly as they were at the base commit (restores deleted ones too). */
export async function restoreFiles(worktree: string, base: string, files: string[]): Promise<void> {
  if (files.length) await git(worktree, 'checkout', base, '--', ...files);
}

/** Stage everything the agent did (new files too) and diff it against the base commit. */
export async function collectDiff(worktree: string, base: string): Promise<{ patch: string; stat: DiffStat }> {
  await git(worktree, 'add', '-A');
  const patch = await git(worktree, 'diff', '--cached', '--binary', base);
  const numstat = await git(worktree, 'diff', '--cached', '--numstat', base);
  const stat: DiffStat = { filesChanged: 0, insertions: 0, deletions: 0, files: [] };
  for (const line of numstat.split(/\r?\n/)) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    stat.filesChanged++;
    stat.insertions += m[1] === '-' ? 0 : Number(m[1]);
    stat.deletions += m[2] === '-' ? 0 : Number(m[2]);
    stat.files.push(m[3]!);
  }
  return { patch, stat };
}

export async function applyPatch(root: string, patchFile: string, check = false): Promise<void> {
  await git(root, 'apply', '--3way', '--whitespace=nowarn', ...(check ? ['--check'] : []), patchFile);
}
