/** What an agent reported about its own run, parsed from its stdout. Every field is optional: agents differ. */
export interface AgentUsage {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  turns?: number;
  /** The agent's final message, trimmed. */
  summary?: string;
  /** The agent itself said the run failed. */
  reportedError?: boolean;
  /** The agent's own explanation, when it gave one (e.g. "model not supported"). */
  errorMessage?: string;
}

export interface BuildContext {
  prompt: string;
  cwd: string;
  model?: string;
  /** Let the agent run shell commands without asking. Off by default. */
  fullAuto: boolean;
}

export interface Invocation {
  args: string[];
  /** When set, the prompt is written to the agent's stdin instead of passed as an argument. */
  stdin?: string;
  env?: Record<string, string>;
}

export interface AgentAdapter {
  /** Short id used on the command line, e.g. "claude". */
  id: string;
  displayName: string;
  /** Executable looked up on PATH. */
  bin: string;
  /** Argument that prints a version string; false when the CLI has none. */
  versionArgs?: string[] | false;
  experimental?: boolean;
  build(ctx: BuildContext): Invocation;
  parse(stdout: string): AgentUsage;
}

export interface DiffStat {
  filesChanged: number;
  insertions: number;
  deletions: number;
  files: string[];
}

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface AgentRunResult {
  agent: string;
  displayName: string;
  version?: string;
  run: number;
  status: 'passed' | 'failed' | 'error' | 'timeout' | 'skipped' | 'done';
  durationMs: number;
  usage: AgentUsage;
  agentExitCode: number | null;
  test?: { passed: boolean; exitCode: number | null; durationMs: number; outputTail: string; timedOut: boolean };
  diff: DiffStat;
  patchFile?: string;
  logFile?: string;
  error?: string;
  rank?: number;
}

export interface ArenaRun {
  id: string;
  task: string;
  repo: string;
  repoName: string;
  baseCommit: string;
  startedAt: string;
  finishedAt: string;
  testCommand?: string;
  setupCommand?: string;
  fullAuto: boolean;
  results: AgentRunResult[];
  tool: { name: string; version: string };
}
