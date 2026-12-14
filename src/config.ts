import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CustomAgentConfig } from './adapters/index.js';

export interface ArenaConfig {
  /** Agents to race when --agents is not given. Default: every detected built-in. */
  agents?: string[];
  /** Extra or overridden agents. */
  customAgents?: Record<string, CustomAgentConfig>;
  test?: string;
  setup?: string;
  timeout?: string;
  testTimeout?: string;
  models?: Record<string, string>;
}

export const CONFIG_FILE = 'arena.config.json';

export function loadConfig(repoRoot: string): ArenaConfig {
  const file = join(repoRoot, CONFIG_FILE);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ArenaConfig;
  } catch (err) {
    throw new Error(`could not read ${CONFIG_FILE}: ${(err as Error).message}`);
  }
}

/** "90s", "20m", "1h", or plain milliseconds. */
export function parseDuration(s: string | undefined, fallbackMs: number): number {
  if (!s) return fallbackMs;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(s.trim());
  if (!m) throw new Error(`bad duration "${s}" (try 90s, 20m or 1h)`);
  const n = Number(m[1]);
  const unit = m[2] ?? 'ms';
  return Math.round(n * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit]!);
}
