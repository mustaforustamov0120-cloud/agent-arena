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
  /** Model the agent says it used. */
  model?: string;
  /** Tool calls: commands run, files edited, files read. */
  actions?: number;
}

export interface BuildContext {
  prompt: string;
  cwd: string;
  model?: string;
  /** Let the agent run shell commands without asking. Off by default. */
  fullAuto: boolean;
  /** The judge. Agents that ask before running commands may run exactly this one. */
  testCommand?: string;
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
  /** One line of live output -> what the agent is doing right now ("run npm test"), if anything. */
  activity?(line: string, cwd?: string): string | undefined;
  /** Model used when none is passed with --model, e.g. from the agent's own config file. */
  defaultModel?(): string | undefined;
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

export interface TestResult {
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  outputTail: string;
  timedOut: boolean;
}

export interface AgentRunResult {
  agent: string;
  displayName: string;
  version?: string;
  model?: string;
  run: number;
  status: 'passed' | 'failed' | 'error' | 'timeout' | 'skipped' | 'done';
  durationMs: number;
  usage: AgentUsage;
  agentExitCode: number | null;
  test?: TestResult;
  diff: DiffStat;
  /** Existing test files the agent changed or deleted. Reverted before judging unless edits were allowed. */
  testEdits?: { files: string[]; reverted: boolean; patchFile?: string };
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
  /** Test files were restored to the original before judging. */
  protectTests?: boolean;
  /** The test on the untouched commit, before any agent. */
  baseline?: TestResult & { error?: string };
  /** Stopped early with Ctrl+C. */
  aborted?: boolean;
  results: AgentRunResult[];
  tool: { name: string; version: string };
}
