import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { codex, codexConfigModel } from '../src/adapters/codex.js';
import { detectProject, isTestFile } from '../src/detect.js';
import { formatRow, LiveView } from '../src/live.js';
import { buildPrompt } from '../src/runner.js';
import { describeTool, unwrapShell } from '../src/usage.js';

const scratch = mkdtempSync(join(tmpdir(), 'arena-units-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const dir = join(scratch, name);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return dir;
}

test('detect: node projects pick the package manager, test script and install command', () => {
  const npm = project('npm', {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '1' } }),
    'package-lock.json': '{}',
  });
  assert.deepEqual(detectProject(npm), { kind: 'Node project (npm)', test: 'npm test', setup: 'npm ci' });

  const pnpm = project('pnpm', {
    'package.json': JSON.stringify({ scripts: { test: 'jest' }, dependencies: { a: '1' } }),
    'pnpm-lock.yaml': '',
  });
  assert.deepEqual(detectProject(pnpm), { kind: 'Node project (pnpm)', test: 'pnpm test', setup: 'pnpm install --frozen-lockfile' });

  // No dependencies: nothing to install. npm's placeholder test script is not a test.
  const bare = project('bare', { 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
  assert.deepEqual(detectProject(bare), { kind: 'Node project (npm)', test: undefined, setup: undefined });

  const bun = project('bun', { 'package.json': JSON.stringify({ scripts: { test: 'bun test' } }), 'bun.lock': '' });
  assert.equal(detectProject(bun).test, 'bun run test');
});

test('detect: python, go, rust, unknown', () => {
  assert.equal(detectProject(project('py', { 'pyproject.toml': '', 'tests/test_x.py': '' })).test, 'python -m pytest -q');
  assert.equal(detectProject(project('py-notests', { 'requirements.txt': '' })).test, undefined);
  assert.equal(detectProject(project('go', { 'go.mod': 'module x' })).test, 'go test ./...');
  assert.equal(detectProject(project('rs', { 'Cargo.toml': '' })).test, 'cargo test');
  assert.deepEqual(detectProject(project('none', { 'README.md': '' })), {});
});

test('isTestFile: common layouts and the files the test command names', () => {
  for (const p of ['test/a.js', 'src/__tests__/b.ts', 'tests/test_api.py', 'pkg/x_test.go', 'src/a.spec.tsx', 'lib/date.test.mjs', 'conftest.py']) {
    assert.ok(isTestFile(p), p);
  }
  for (const p of ['src/date.js', 'src/testing-utils.ts', 'README.md', 'contest.py']) assert.ok(!isTestFile(p), p);
  assert.ok(isTestFile('check.mjs', 'node check.mjs'));
  assert.ok(isTestFile('scripts/verify.sh', 'bash ./scripts/verify.sh --strict'));
  assert.ok(!isTestFile('check.mjs', 'npm test'));
});

test('unwrapShell and describeTool turn tool calls into a few words', () => {
  assert.equal(unwrapShell(`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command 'git status --short'`), 'git status --short');
  assert.equal(unwrapShell(`/bin/bash -lc "npm test"`), 'npm test');
  assert.equal(unwrapShell('npm test'), 'npm test');
  assert.equal(describeTool('Bash', 'npm   test'), 'run npm test');
  assert.equal(describeTool('Write', 'C:\\w\\repo\\src\\a.js'), 'edit src/a.js');
  assert.equal(describeTool('Grep', 'parseDate'), 'search parseDate');
  // Paths inside the agent's worktree read as repo paths, not as the worktree folder's name.
  assert.equal(describeTool('Read', 'C:\\Temp\\agent-arena\\demo-1\\claude\\package.json', 'C:\\Temp\\agent-arena\\demo-1\\claude'), 'read package.json');
  assert.equal(describeTool('Edit', '/tmp/wt/codex/src/deep/a.js', '/tmp/wt/codex'), 'edit src/deep/a.js');
  assert.equal(describeTool('Bash', 'node /tmp/wt/codex/check.mjs', '/tmp/wt/codex'), 'run node ./check.mjs');
  assert.equal(describeTool('Read', 'src/a.js'), 'read src/a.js');
  assert.equal(describeTool('TodoWrite', undefined), 'update its plan');
  assert.equal(describeTool('Bash', 'x'.repeat(200)).length, 72);
});

test('codex: live activity, step count and the model from config.toml', () => {
  const started = (item: object) => JSON.stringify({ type: 'item.started', item });
  assert.equal(codex.activity!(started({ type: 'command_execution', command: "bash -lc 'npm test'" })), 'run npm test');
  assert.equal(codex.activity!(started({ type: 'file_change', changes: [{ path: '/tmp/wt/src/a.js', kind: 'update' }] })), 'edit src/a.js');
  assert.equal(codex.activity!('{"type":"turn.started"}'), undefined);

  const out = [
    '{"type":"item.completed","item":{"type":"command_execution","command":"ls"}}',
    '{"type":"item.completed","item":{"type":"file_change","changes":[]}}',
    '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}',
  ].join('\n');
  assert.equal(codex.parse(out).actions, 2);

  assert.equal(codexConfigModel('model = "gpt-6.2-sol"\nmodel_reasoning_effort = "xhigh"\n[profiles.fast]\nmodel = "mini"'), 'gpt-6.2-sol');
  assert.equal(codexConfigModel('[profiles.fast]\nmodel = "mini"'), undefined);
});

test('live board rows', () => {
  const now = 100_000;
  assert.equal(formatRow({ label: 'claude', phase: 'queued', steps: 0 }, now, 0, 6), '· claude  waiting');
  assert.equal(
    formatRow({ label: 'codex', phase: 'working', startedAt: now - 65_000, steps: 3, activity: 'run npm test' }, now, 0, 6),
    '⠋ codex   working  1:05 · 3 steps · run npm test',
  );
  assert.equal(formatRow({ label: 'claude', phase: 'finished', status: 'passed', durationMs: 70_500, steps: 1 }, now, 0, 6), '✔ claude  passed   1m 11s · 1 step');
});

test('every agent gets the same prompt, which names the judge', () => {
  assert.match(buildPrompt('Fix it', 'npm test', false), /^Fix it\n\nYour change will be checked by running `npm test`.*Do not commit\.\)$/s);
  assert.doesNotMatch(buildPrompt('Fix it', undefined, false), /checked by/);
  assert.equal(buildPrompt('Fix it', 'npm test', true), 'Fix it');
});

test('live board on a terminal: redraws in place, keeps messages above, never wraps', () => {
  const saved = process.env.CI;
  delete process.env.CI;
  let screen = '';
  const fake = { isTTY: true, columns: 60, write: (s: string) => ((screen += s), true) } as unknown as NodeJS.WriteStream;
  try {
    const view = new LiveView(fake);
    assert.equal(view.tty, true);
    view.add('claude');
    view.add('codex');
    view.update('claude', { phase: 'working' });
    view.update('claude', { activity: 'run ' + 'x'.repeat(100) });
    view.log('✓ Baseline: fails');
    view.update('codex', { status: 'passed', durationMs: 1000 });
    view.stop();
  } finally {
    if (saved !== undefined) process.env.CI = saved;
  }
  // Each redraw moves up over the two board lines and clears them.
  assert.ok(screen.includes('\x1b[2A\x1b[0J'));
  const finalBoard = screen.split('\x1b[0J').at(-1)!;
  assert.match(finalBoard, /✔ codex +passed/);
  for (const line of finalBoard.split('\n')) assert.ok([...line].length <= 59, line);
  assert.ok(screen.indexOf('Baseline') < screen.lastIndexOf('claude'), 'the message is printed above the board');
});
