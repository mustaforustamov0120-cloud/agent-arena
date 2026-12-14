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
