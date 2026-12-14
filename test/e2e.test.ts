import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { applyPatch } from '../src/git.js';
import { summarize, winner } from '../src/rank.js';
import { htmlReport } from '../src/report/html.js';
import { markdownSummary, terminalTable } from '../src/report/text.js';
import { runArena } from '../src/runner.js';

const scratch = mkdtempSync(join(tmpdir(), 'arena-e2e-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const repo = join(scratch, 'repo');
const agentsDir = join(scratch, 'agents');

function sh(cwd: string, ...args: string[]) {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });
}

function setup() {
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'add.mjs'), 'export function add(a, b) {\n  return a - b;\n}\n');
  writeFileSync(
    join(repo, 'check.mjs'),
    "import { add } from './add.mjs';\nif (add(2, 3) !== 5) { console.error('add(2,3) =', add(2, 3)); process.exit(1); }\nconsole.log('ok');\n",
  );
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'init');

  execFileSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(agentsDir)})`]);
  // Fixes the bug and reports usage the way Claude Code does.
  writeFileSync(
    join(agentsDir, 'fixer.mjs'),
    `import { writeFileSync } from 'node:fs';
writeFileSync('add.mjs', 'export function add(a, b) {\\n  return a + b;\\n}\\n');
console.log(JSON.stringify({ result: 'Fixed: ' + process.argv[2].slice(0, 20), total_cost_usd: 0.12, usage: { input_tokens: 1200, output_tokens: 80 } }));
`,
  );
  // Makes a change that does not fix anything.
  writeFileSync(
    join(agentsDir, 'wrong.mjs'),
    `import { appendFileSync } from 'node:fs';
appendFileSync('add.mjs', '// looks fine to me\\n');
console.log('I think it works.');
`,
  );
  // Fails before doing anything, like an agent that is not logged in.
  writeFileSync(join(agentsDir, 'crash.mjs'), "console.error('not logged in'); process.exit(3);\n");
  // Never finishes.
  writeFileSync(join(agentsDir, 'slow.mjs'), 'setTimeout(() => {}, 600_000);\n');
}

test('races fake agents end to end: pass, fail, timeout, missing', async () => {
  setup();
  const logs: string[] = [];
  const { run, outDir } = await runArena({
    cwd: repo,
    task: 'Fix add() so that add(2, 3) === 5',
    config: {
      customAgents: {
        fixer: { command: 'node', args: [join(agentsDir, 'fixer.mjs'), '{prompt}'] },
        wrong: { command: 'node', args: [join(agentsDir, 'wrong.mjs'), '{prompt}'] },
        slow: { command: 'node', args: [join(agentsDir, 'slow.mjs')] },
        crash: { command: 'node', args: [join(agentsDir, 'crash.mjs')] },
        ghost: { command: 'definitely-not-installed-agent-xyz' },
      },
    },
    agents: ['wrong', 'slow', 'crash', 'fixer', 'ghost'],
    test: 'node check.mjs',
    runs: 1,
    // Generous: CI runners and Windows can take seconds just to start node. "slow" never ends.
    timeoutMs: 90_000,
    testTimeoutMs: 30_000,
    parallel: true,
    fullAuto: false,
    keepWorktrees: false,
    rawPrompt: false,
    models: {},
    log: (m) => logs.push(m),
  });

  const by = Object.fromEntries(run.results.map((x) => [x.agent, x]));
  assert.equal(by.fixer!.status, 'passed');
  assert.equal(by.fixer!.usage.costUsd, 0.12);
  assert.equal(by.fixer!.usage.inputTokens, 1200);
  assert.deepEqual(by.fixer!.diff.files, ['add.mjs']);
  assert.ok(by.fixer!.usage.summary?.startsWith('Fixed: Fix add()'));
  assert.equal(by.wrong!.status, 'failed');
  assert.equal(by.wrong!.diff.insertions, 1);
  assert.equal(by.slow!.status, 'timeout');
  assert.equal(by.ghost!.status, 'skipped');
  assert.equal(by.crash!.status, 'error');
  assert.match(by.crash!.error!, /exited with code 3/);

  const summaries = summarize(run.results);
  assert.equal(winner(summaries)?.agent, 'fixer');
  assert.equal(summaries[0]!.agent, 'fixer');
  assert.equal(summaries[1]!.agent, 'wrong');
  assert.equal(summaries.at(-1)!.agent, 'ghost');

  // The user's checkout is untouched and .arena/ stays out of git status.
  assert.match(readFileSync(join(repo, 'add.mjs'), 'utf8'), /a - b/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), '');
  assert.ok(existsSync(join(outDir, 'results.json')));
  assert.ok(existsSync(join(outDir, 'fixer.log')));

  const html = htmlReport(run, summaries);
  assert.match(html, /fixer wins/);
  assert.ok(!html.includes('<script'), 'report has no scripts');
  assert.match(markdownSummary(run, summaries), /\| 🥇 \| fixer \| ✅ pass \|/);
  assert.match(terminalTable(summaries), /fixer/);

  // `apply` brings the winner's change into the real checkout.
  await applyPatch(repo, by.fixer!.patchFile!);
  assert.match(readFileSync(join(repo, 'add.mjs'), 'utf8'), /a \+ b/);
  execFileSync('node', ['check.mjs'], { cwd: repo });
});
