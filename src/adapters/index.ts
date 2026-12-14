import type { AgentAdapter } from '../types.js';
import { claude } from './claude.js';
import { codex } from './codex.js';
import { cursor } from './cursor.js';
import { customAdapter, type CustomAgentConfig } from './custom.js';
import { gemini } from './gemini.js';
import { opencode } from './opencode.js';

export const BUILTIN_ADAPTERS: AgentAdapter[] = [claude, codex, opencode, cursor, gemini];

/** Built-ins plus agents from arena.config.json. A config entry with a built-in id replaces it. */
export function allAdapters(custom: Record<string, CustomAgentConfig> = {}): AgentAdapter[] {
  const map = new Map<string, AgentAdapter>(BUILTIN_ADAPTERS.map((a) => [a.id, a]));
  for (const [id, cfg] of Object.entries(custom)) map.set(id, customAdapter(id, cfg));
  return [...map.values()];
}

export type { CustomAgentConfig };
