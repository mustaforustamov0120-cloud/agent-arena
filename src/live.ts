import { fmtDuration } from './report/format.js';
import type { AgentRunResult } from './types.js';

export type Phase = 'queued' | 'setup' | 'working' | 'testing' | 'finished';

/** What the runner tells the screen about one agent run. */
export interface JobUpdate {
  phase?: Phase;
  /** A step the agent just took, e.g. "run npm test". */
  activity?: string;
  status?: AgentRunResult['status'];
  durationMs?: number;
}

export interface Row {
  label: string;
  phase: Phase;
  startedAt?: number;
  durationMs?: number;
  activity?: string;
  steps: number;
  status?: AgentRunResult['status'];
}

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const DONE_ICON: Record<AgentRunResult['status'], string> = {
  passed: '✔',
  done: '✔',
  failed: '✘',
  error: '✘',
  timeout: '⏱',
  skipped: '–',
};
const PHASE_TEXT: Record<Phase, string> = {
  queued: 'waiting',
  setup: 'installing',
  working: 'working',
  testing: 'testing',
  finished: '',
};

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** One line of the live board. Pure, so it can be tested. */
export function formatRow(r: Row, now: number, frame: number, labelWidth: number): string {
  const label = r.label.padEnd(labelWidth);
  const steps = r.steps ? ` · ${r.steps} step${r.steps === 1 ? '' : 's'}` : '';
  if (r.phase === 'finished' && r.status) {
    const time = r.status === 'skipped' ? 'not installed' : fmtDuration(r.durationMs ?? 0);
    return `${DONE_ICON[r.status]} ${label}  ${r.status.padEnd(8)} ${time}${steps}`;
  }
  if (r.phase === 'queued') return `· ${label}  ${PHASE_TEXT.queued}`;
  const elapsed = r.startedAt ? clock(now - r.startedAt) : '0:00';
  const doing = r.phase === 'working' && r.activity ? ` · ${r.activity}` : '';
  return `${SPIN[frame % SPIN.length]} ${label}  ${PHASE_TEXT[r.phase].padEnd(8)} ${elapsed}${steps}${doing}`;
}

/**
 * The race on screen. On a terminal it redraws one line per agent every second; in CI or when
 * piped to a file it prints each change as a plain line instead.
 */
export class LiveView {
  private rows = new Map<string, Row>();
  private timer?: NodeJS.Timeout;
  private drawn = 0;
  private frame = 0;
  readonly tty: boolean;

  constructor(private out: NodeJS.WriteStream = process.stdout) {
    this.tty = Boolean(out.isTTY) && !process.env.CI && process.env.TERM !== 'dumb';
  }

  add(label: string): void {
    this.rows.set(label, { label, phase: 'queued', steps: 0 });
  }

  update(label: string, u: JobUpdate): void {
    const row = this.rows.get(label) ?? { label, phase: 'queued' as Phase, steps: 0 };
    this.rows.set(label, row);
    if (u.phase && u.phase !== row.phase) {
      if (row.startedAt === undefined && u.phase !== 'queued') row.startedAt = Date.now();
      row.phase = u.phase;
      if (!this.tty && u.phase !== 'finished') this.out.write(`  ${label}: ${PHASE_TEXT[u.phase]}…\n`);
    }
    if (u.activity) {
      row.activity = u.activity;
      row.steps++;
      if (!this.tty) this.out.write(`  ${label}: ${u.activity}\n`);
    }
    if (u.status) {
      row.status = u.status;
      row.durationMs = u.durationMs;
      row.phase = 'finished';
      if (!this.tty) this.out.write(`  ${label}: ${u.status}${u.status === 'skipped' ? '' : ` in ${fmtDuration(u.durationMs ?? 0)}`}\n`);
    }
    if (this.tty) this.render();
  }

  /** A message above the board. */
  log(msg: string): void {
    if (!this.tty) return void this.out.write(`${msg}\n`);
    this.clear();
    this.out.write(`${msg}\n`);
    this.render();
  }

  start(): void {
    if (!this.tty) return;
    this.render();
    this.timer = setInterval(() => {
      this.frame++;
      this.render();
    }, 1000);
    this.timer.unref();
  }

  /** Leave the final board on screen. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.tty) this.render();
    this.drawn = 0;
  }

  private clear(): void {
    if (this.drawn) this.out.write(`\x1b[${this.drawn}A\x1b[0J`);
    this.drawn = 0;
  }

  private render(): void {
    const width = Math.max(40, (this.out.columns ?? 100) - 1);
    const labelWidth = Math.max(...[...this.rows.keys()].map((k) => k.length), 6);
    const now = Date.now();
    const lines = [...this.rows.values()].map((r) => {
      const line = formatRow(r, now, this.frame, labelWidth);
      // Never wrap: a wrapped line breaks the cursor math on the next redraw.
      return [...line].length > width ? `${[...line].slice(0, width - 1).join('')}…` : line;
    });
    this.clear();
    if (lines.length) this.out.write(`${lines.join('\n')}\n`);
    this.drawn = lines.length;
  }
}
