import type { AgentAdapter } from '../types.js';
import { genericUsage } from '../usage.js';

/**
 * An agent described in arena.config.json, so any CLI agent can enter the arena
 * without a code change:
 *
 *   "agents": {
 *     "zcode": { "command": "zcode", "args": ["run", "{prompt}"] },
 *     "aider": { "command": "aider", "args": ["--yes-always", "--message", "{prompt}"] }
 *   }
 *
 * Placeholders: {prompt}, {model}. With "promptVia": "stdin" the prompt is piped instead.
 */
export interface CustomAgentConfig {
  command: string;
  args?: string[];
  promptVia?: 'arg' | 'stdin';
  fullAutoArgs?: string[];
  displayName?: string;
  versionArgs?: string[] | false;
  env?: Record<string, string>;
}

export function customAdapter(id: string, cfg: CustomAgentConfig): AgentAdapter {
  if (!cfg.command) throw new Error(`agent "${id}" in arena.config.json needs a "command"`);
  return {
    id,
    displayName: cfg.displayName ?? id,
    bin: cfg.command,
    versionArgs: cfg.versionArgs ?? false,
    build({ prompt, model, fullAuto }) {
      const viaStdin = cfg.promptVia === 'stdin';
      const args = (cfg.args ?? (viaStdin ? [] : ['{prompt}']))
        .map((a) => a.replaceAll('{prompt}', viaStdin ? '' : prompt).replaceAll('{model}', model ?? ''))
        .filter((a) => a !== '');
      if (fullAuto && cfg.fullAutoArgs) args.unshift(...cfg.fullAutoArgs);
      return { args, stdin: viaStdin ? prompt : undefined, env: cfg.env };
    },
    parse: genericUsage,
  };
}
