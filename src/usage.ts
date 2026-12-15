import type { AgentUsage } from './types.js';

/** Parse stdout as one JSON document, or as JSON Lines. Non-JSON lines are skipped. */
export function parseJsonish(stdout: string): unknown[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    /* fall through to JSONL */
  }
  const out: unknown[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const l = line.trim();
    if (!l.startsWith('{') && !l.startsWith('[')) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* not JSON */
    }
  }
  return out;
}

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function add(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a + b;
}

export function trimSummary(s: unknown, max = 600): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

const COST_KEYS = ['total_cost_usd', 'totalCostUsd', 'cost_usd', 'costUsd', 'costUSD', 'cost'];
const IN_KEYS = ['input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens', 'input'];
const OUT_KEYS = ['output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens', 'output'];

function pick(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = num(obj[k]);
    if (v !== undefined) return v;
  }
  return undefined;
}

function findLast(value: unknown, test: (o: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
  let found: Record<string, unknown> | undefined;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (test(o)) found = o;
      Object.values(o).forEach(walk);
    }
  };
  walk(value);
  return found;
}

/**
 * Best-effort usage for agents without a dedicated parser: takes the last object in the
 * output that carries a cost, and the last one that carries token counts.
 */
export function genericUsage(stdout: string): AgentUsage {
  const docs = parseJsonish(stdout);
  if (docs.length === 0) return { summary: trimSummary(stdout.split(/\r?\n/).slice(-8).join('\n')) };
  const costObj = findLast(docs, (o) => pick(o, COST_KEYS) !== undefined);
  const tokObj = findLast(docs, (o) => pick(o, IN_KEYS) !== undefined || pick(o, OUT_KEYS) !== undefined);
  const textObj = findLast(docs, (o) => typeof o.result === 'string' || typeof o.text === 'string');
  return {
    costUsd: costObj ? pick(costObj, COST_KEYS) : undefined,
    inputTokens: tokObj ? pick(tokObj, IN_KEYS) : undefined,
    outputTokens: tokObj ? pick(tokObj, OUT_KEYS) : undefined,
    summary: textObj ? trimSummary(textObj.result ?? textObj.text) : undefined,
  };
}

/** `"C:\...\powershell.exe" -NoProfile -Command 'git status'` or `bash -lc "npm test"` -> the command inside. */
export function unwrapShell(cmd: string): string {
  const m = /^\s*"?[^"\s]*(?:powershell|pwsh|bash|sh|zsh|cmd)(?:\.exe)?"?\s+(?:-\S+\s+)*?(?:-Command|-c|-lc|\/c)\s+(.+)$/is.exec(cmd);
  if (!m) return cmd.trim();
  const inner = m[1]!.trim();
  const q = inner[0];
  return (q === '"' || q === "'") && inner.endsWith(q) ? inner.slice(1, -1).replaceAll(`${q}${q}`, q) : inner;
}

const slash = (p: string) => p.replace(/\\/g, '/');

/** A path as the user would say it: relative to the repo when it's inside the agent's worktree. */
function shortPath(p: string, cwd?: string): string {
  const path = slash(p);
  const root = cwd ? slash(cwd).replace(/\/+$/, '') : '';
  if (root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return path.slice(root.length + 1);
  if (!/^([a-z]:)?\//i.test(path)) return path;
  return path.split('/').filter(Boolean).slice(-2).join('/');
}

/** Absolute worktree paths inside a command become "." */
function relCommand(cmd: string, cwd?: string): string {
  if (!cwd) return cmd;
  let out = cmd;
  for (const form of new Set([cwd, slash(cwd), cwd.replace(/\//g, '\\')])) out = out.split(form).join('.');
  return out;
}

const EDIT_TOOLS = /^(write|edit|multiedit|notebookedit|str_replace|apply_patch|create|replace)/i;
const RUN_TOOLS = /^(bash|powershell|shell|run|exec|terminal|command)/i;
const READ_TOOLS = /^(read|view|cat|open)/i;
const SEARCH_TOOLS = /^(grep|glob|search|find|ls|list)/i;

const MAX_ACTIVITY = 72;

function clip(s: string): string {
  return s.length > MAX_ACTIVITY ? `${s.slice(0, MAX_ACTIVITY - 1)}…` : s;
}

/** A tool call in a few words for the live view: "run npm test", "edit src/date.js". */
export function describeTool(name: string, target: unknown, cwd?: string): string {
  return clip(describe(name, target, cwd));
}

function describe(name: string, target: unknown, cwd?: string): string {
  const t = typeof target === 'string' ? target.replace(/\s+/g, ' ').trim() : '';
  if (RUN_TOOLS.test(name)) return t ? `run ${relCommand(unwrapShell(t), cwd)}` : 'run a command';
  if (EDIT_TOOLS.test(name)) return t ? `edit ${shortPath(t, cwd)}` : 'edit a file';
  if (READ_TOOLS.test(name)) return t ? `read ${shortPath(t, cwd)}` : 'read a file';
  if (SEARCH_TOOLS.test(name)) return t ? `search ${t}` : 'search';
  if (/^web/i.test(name)) return t ? `${name.toLowerCase()} ${t}` : name.toLowerCase();
  if (/^(task|agent)$/i.test(name)) return 'start a subagent';
  if (/^todo/i.test(name)) return 'update its plan';
  return name;
}
