import type { AgentAdapter } from '../types.js';
import { describeTool, num, parseJsonish, trimSummary } from '../usage.js';

type Json = Record<string, unknown>;

function toolUses(e: Json): Json[] {
  const msg = e.message as Json | undefined;
  if (e.type !== 'assistant' || !msg || !Array.isArray(msg.content)) return [];
  return (msg.content as Json[]).filter((c) => c && c.type === 'tool_use');
}

/**
 * Claude Code, headless: `claude -p --output-format stream-json --verbose`, prompt on stdin.
 * One JSON event per line; the last one (type "result") carries cost, tokens and the final answer.
 */
export const claude: AgentAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  bin: 'claude',
  versionArgs: ['--version'],
  build({ prompt, model, fullAuto, testCommand }) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (fullAuto) args.push('--dangerously-skip-permissions');
    else {
      args.push('--permission-mode', 'acceptEdits');
      // Codex may run commands inside its sandbox; let Claude run the judge too, and nothing else.
      if (testCommand) args.push('--allowedTools', `Bash(${testCommand})`, `PowerShell(${testCommand})`);
    }
    if (model) args.push('--model', model);
    return { args, stdin: prompt };
  },
  parse(stdout) {
    const docs = parseJsonish(stdout) as Json[];
    let model: string | undefined;
    let actions = 0;
    for (const d of docs) {
      if (!d || typeof d !== 'object') continue;
      if (d.type === 'system' && d.subtype === 'init' && typeof d.model === 'string') model = d.model;
      actions += toolUses(d).length;
    }
    // The result event (also the whole output with the older --output-format json).
    const result = [...docs].reverse().find((d) => d && typeof d === 'object' && 'total_cost_usd' in d) ?? docs.at(-1);
    if (!result || typeof result !== 'object') return { summary: trimSummary(stdout.split(/\r?\n/).slice(-8).join('\n')) };
    const usage = (result.usage ?? {}) as Json;
    const input =
      (num(usage.input_tokens) ?? 0) +
      (num(usage.cache_creation_input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0);
    if (!model && result.modelUsage && typeof result.modelUsage === 'object') model = Object.keys(result.modelUsage)[0];
    return {
      costUsd: num(result.total_cost_usd),
      inputTokens: input || undefined,
      outputTokens: num(usage.output_tokens),
      turns: num(result.num_turns),
      summary: trimSummary(result.result),
      reportedError: result.is_error === true,
      errorMessage: result.is_error === true ? trimSummary(result.result, 300) : undefined,
      model,
      actions: actions || undefined,
    };
  },
  activity(line, cwd) {
    if (!line.startsWith('{')) return undefined;
    let e: Json;
    try {
      e = JSON.parse(line) as Json;
    } catch {
      return undefined;
    }
    const use = toolUses(e).at(-1);
    if (!use) return undefined;
    const input = (use.input ?? {}) as Json;
    return describeTool(String(use.name), input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url, cwd);
  },
};
