import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentUsage } from '../types.js';
import { add, describeTool, num, parseJsonish, trimSummary } from '../usage.js';

type Json = Record<string, unknown>;

const ACTION_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call', 'web_search']);

/** The top-level `model = "..."` in ~/.codex/config.toml (or $CODEX_HOME), which codex uses by default. */
export function codexConfigModel(configToml: string): string | undefined {
  for (const line of configToml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break; // a [section] starts: the rest is not top level
    const m = /^\s*model\s*=\s*["']([^"']+)["']/.exec(line);
    if (m) return m[1];
  }
  return undefined;
}

/** OpenAI Codex CLI: `codex exec --json`, JSONL events, prompt on stdin. */
export const codex: AgentAdapter = {
  id: 'codex',
  displayName: 'Codex CLI',
  bin: 'codex',
  versionArgs: ['--version'],
  build({ prompt, model, fullAuto }) {
    const args = ['exec', '--json', '--ephemeral'];
    if (fullAuto) args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('--sandbox', 'workspace-write');
    if (model) args.push('--model', model);
    args.push('-');
    return { args, stdin: prompt };
  },
  parse(stdout) {
    const events = parseJsonish(stdout) as Json[];
    const out: AgentUsage = { turns: 0, actions: 0 };
    for (const e of events) {
      if (!e || typeof e !== 'object') continue;
      const type = String(e.type ?? '');
      if (type === 'turn.completed') {
        const u = (e.usage ?? {}) as Json;
        out.inputTokens = add(out.inputTokens, num(u.input_tokens));
        out.outputTokens = add(out.outputTokens, num(u.output_tokens));
        out.turns = (out.turns ?? 0) + 1;
      } else if (type === 'item.completed') {
        const item = (e.item ?? {}) as Json;
        if (item.type === 'agent_message' || item.item_type === 'assistant_message') {
          out.summary = trimSummary(item.text) ?? out.summary;
        } else if (ACTION_ITEMS.has(String(item.type))) {
          out.actions = (out.actions ?? 0) + 1;
        }
      } else if (type === 'turn.failed' || type === 'error') {
        out.reportedError = true;
        const err = (e.error ?? {}) as Json;
        out.errorMessage = trimSummary(e.message ?? err.message, 300) ?? out.errorMessage;
      }
    }
    if (!out.turns) delete out.turns;
    if (!out.actions) delete out.actions;
    return out;
  },
  activity(line, cwd) {
    if (!line.includes('"item.started"')) return undefined;
    try {
      const item = ((JSON.parse(line) as Json).item ?? {}) as Json;
      if (item.type === 'command_execution') return describeTool('run', item.command, cwd);
      if (item.type === 'file_change') {
        const first = (Array.isArray(item.changes) ? (item.changes[0] as Json | undefined) : undefined)?.path;
        return describeTool('edit', first, cwd);
      }
      if (item.type === 'web_search') return describeTool('web_search', item.query);
      if (item.type === 'mcp_tool_call') return describeTool(String(item.tool ?? 'tool'), undefined);
    } catch {
      /* not an event */
    }
    return undefined;
  },
  defaultModel() {
    try {
      return codexConfigModel(readFileSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml'), 'utf8'));
    } catch {
      return undefined;
    }
  },
};
