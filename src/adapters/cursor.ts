import type { AgentAdapter } from '../types.js';
import { genericUsage } from '../usage.js';

/** Cursor CLI: `cursor-agent -p --output-format json`. */
export const cursor: AgentAdapter = {
  id: 'cursor',
  displayName: 'Cursor CLI',
  bin: 'cursor-agent',
  versionArgs: ['--version'],
  experimental: true,
  build({ prompt, model, fullAuto }) {
    const args = ['-p', '--output-format', 'json'];
    if (fullAuto) args.push('--force');
    if (model) args.push('--model', model);
    args.push(prompt);
    return { args };
  },
  parse(stdout) {
    const u = genericUsage(stdout);
    return { ...u, reportedError: /"is_error"\s*:\s*true/.test(stdout) || undefined };
  },
};
