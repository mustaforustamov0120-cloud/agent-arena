import type { AgentAdapter, AgentUsage } from '../types.js';
import { add, genericUsage, num, parseJsonish, trimSummary } from '../usage.js';

/** OpenCode: `opencode run --format json`, JSONL events with per-step cost and tokens. */
export const opencode: AgentAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  bin: 'opencode',
  versionArgs: ['--version'],
  build({ prompt, model }) {
    const args = ['run', '--format', 'json'];
    if (model) args.push('--model', model);
    args.push(prompt);
    return { args };
  },
  parse(stdout) {
    const events = parseJsonish(stdout) as Record<string, unknown>[];
    const out: AgentUsage = {};
    let steps = 0;
    for (const e of events) {
      if (!e || typeof e !== 'object') continue;
      const part = (e.part ?? e) as Record<string, unknown>;
      const type = String(e.type ?? part.type ?? '');
      if (type === 'step_finish' || type === 'step-finish') {
        const tokens = (part.tokens ?? {}) as Record<string, unknown>;
        out.costUsd = add(out.costUsd, num(part.cost));
        out.inputTokens = add(out.inputTokens, num(tokens.input));
        out.outputTokens = add(out.outputTokens, num(tokens.output));
        steps++;
      } else if (type === 'text') {
        out.summary = trimSummary(part.text) ?? out.summary;
      } else if (type === 'error') {
        out.reportedError = true;
        const err = (e.error ?? part.error ?? {}) as Record<string, unknown>;
        out.errorMessage = trimSummary(err.message ?? e.message, 300) ?? out.errorMessage;
      }
    }
    if (steps === 0) return { ...genericUsage(stdout), reportedError: out.reportedError, errorMessage: out.errorMessage };
    out.turns = steps;
    return out;
  },
};
