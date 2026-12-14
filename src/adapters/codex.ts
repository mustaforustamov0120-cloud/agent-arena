import type { AgentAdapter, AgentUsage } from '../types.js';
import { add, num, parseJsonish, trimSummary } from '../usage.js';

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
    const events = parseJsonish(stdout) as Record<string, unknown>[];
    const out: AgentUsage = { turns: 0 };
    for (const e of events) {
      if (!e || typeof e !== 'object') continue;
      const type = String(e.type ?? '');
      if (type === 'turn.completed') {
        const u = (e.usage ?? {}) as Record<string, unknown>;
        out.inputTokens = add(out.inputTokens, num(u.input_tokens));
        out.outputTokens = add(out.outputTokens, num(u.output_tokens));
        out.turns = (out.turns ?? 0) + 1;
      } else if (type === 'item.completed') {
        const item = (e.item ?? {}) as Record<string, unknown>;
        if (item.type === 'agent_message' || item.item_type === 'assistant_message') {
          out.summary = trimSummary(item.text) ?? out.summary;
        }
      } else if (type === 'turn.failed' || type === 'error') {
        out.reportedError = true;
        const err = (e.error ?? {}) as Record<string, unknown>;
        out.errorMessage = trimSummary(e.message ?? err.message, 300) ?? out.errorMessage;
      }
    }
    if (!out.turns) delete out.turns;
    return out;
  },
};
