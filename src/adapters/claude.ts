import type { AgentAdapter } from '../types.js';
import { num, parseJsonish, trimSummary } from '../usage.js';

/** Claude Code, headless: `claude -p --output-format json`, prompt on stdin. */
export const claude: AgentAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  bin: 'claude',
  versionArgs: ['--version'],
  build({ prompt, model, fullAuto }) {
    const args = ['-p', '--output-format', 'json'];
    if (fullAuto) args.push('--dangerously-skip-permissions');
    else args.push('--permission-mode', 'acceptEdits');
    if (model) args.push('--model', model);
    return { args, stdin: prompt };
  },
  parse(stdout) {
    const docs = parseJsonish(stdout) as Record<string, unknown>[];
    // --output-format json prints one result object; take the last one that looks like it.
    const result = [...docs].reverse().find((d) => d && typeof d === 'object' && 'total_cost_usd' in d) ?? docs.at(-1);
    if (!result || typeof result !== 'object') return { summary: trimSummary(stdout) };
    const usage = (result.usage ?? {}) as Record<string, unknown>;
    const input =
      (num(usage.input_tokens) ?? 0) +
      (num(usage.cache_creation_input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0);
    return {
      costUsd: num(result.total_cost_usd),
      inputTokens: input || undefined,
      outputTokens: num(usage.output_tokens),
      turns: num(result.num_turns),
      summary: trimSummary(result.result),
      reportedError: result.is_error === true,
      errorMessage: result.is_error === true ? trimSummary(result.result, 300) : undefined,
    };
  },
};
