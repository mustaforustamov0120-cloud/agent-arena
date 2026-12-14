import type { AgentAdapter, AgentUsage } from '../types.js';
import { add, genericUsage, num, parseJsonish, trimSummary } from '../usage.js';

/** Gemini CLI: `gemini -p <prompt> --output-format json`. */
export const gemini: AgentAdapter = {
  id: 'gemini',
  displayName: 'Gemini CLI',
  bin: 'gemini',
  versionArgs: ['--version'],
  experimental: true,
  build({ prompt, model, fullAuto }) {
    const args = ['--output-format', 'json'];
    if (fullAuto) args.push('--yolo');
    if (model) args.push('--model', model);
    args.push('-p', prompt);
    return { args };
  },
  parse(stdout) {
    const doc = parseJsonish(stdout).at(-1) as Record<string, unknown> | undefined;
    const stats = (doc?.stats ?? {}) as Record<string, unknown>;
    const models = (stats.models ?? {}) as Record<string, Record<string, unknown>>;
    if (!doc || Object.keys(models).length === 0) return genericUsage(stdout);
    const out: AgentUsage = { summary: trimSummary(doc.response) };
    for (const m of Object.values(models)) {
      const t = (m.tokens ?? {}) as Record<string, unknown>;
      out.inputTokens = add(out.inputTokens, num(t.prompt));
      out.outputTokens = add(out.outputTokens, num(t.candidates));
    }
    if (doc.error) out.reportedError = true;
    return out;
  },
};
