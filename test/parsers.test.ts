import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claude } from '../src/adapters/claude.js';
import { codex } from '../src/adapters/codex.js';
import { customAdapter } from '../src/adapters/custom.js';
import { gemini } from '../src/adapters/gemini.js';
import { opencode } from '../src/adapters/opencode.js';
import { parseDuration } from '../src/config.js';
import { summarize, winner } from '../src/rank.js';
import type { AgentRunResult } from '../src/types.js';
import { genericUsage } from '../src/usage.js';

test('claude: reads cost, tokens incl. cache, turns and result', () => {
  const out = JSON.stringify({
    type: 'result',
    is_error: false,
    num_turns: 7,
    result: 'Fixed the parser.',
    total_cost_usd: 0.4213,
    usage: { input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 800 },
  });
  assert.deepEqual(claude.parse(out), {
    costUsd: 0.4213,
    inputTokens: 6100,
    outputTokens: 800,
    turns: 7,
    summary: 'Fixed the parser.',
    reportedError: false,
    errorMessage: undefined,
    model: undefined,
    actions: undefined,
  });
});

test('claude: stream-json gives model, steps and live activity', () => {
  const out = [
    '{"type":"system","subtype":"init","model":"claude-opus-5-5","tools":["Bash"]}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"Let me look."},{"type":"tool_use","name":"Read","input":{"file_path":"/w/src/date.js"}}]}}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/w/src/date.js"}}]}}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"npm test"}}]}}',
    '{"type":"result","subtype":"success","is_error":false,"num_turns":4,"result":"Done.","total_cost_usd":0.2,"usage":{"input_tokens":10,"output_tokens":5}}',
  ];
  const u = claude.parse(out.join('\n'));
  assert.equal(u.model, 'claude-opus-5-5');
  assert.equal(u.actions, 3);
  assert.equal(u.costUsd, 0.2);
  assert.equal(u.summary, 'Done.');
  assert.equal(claude.activity!(out[1]!), 'read src/date.js');
  assert.equal(claude.activity!(out[2]!), 'edit src/date.js');
  assert.equal(claude.activity!(out[3]!), 'run npm test');
  assert.equal(claude.activity!(out[0]!), undefined);
  assert.equal(claude.activity!('not json'), undefined);
});

test('claude: prompt goes on stdin, safe mode by default', () => {
  const inv = claude.build({ prompt: 'do it', cwd: '.', fullAuto: false });
  assert.equal(inv.stdin, 'do it');
  assert.ok(inv.args.includes('acceptEdits'));
  assert.ok(!inv.args.includes('--dangerously-skip-permissions'));
  assert.ok(claude.build({ prompt: 'x', cwd: '.', fullAuto: true }).args.includes('--dangerously-skip-permissions'));
  // In safe mode Claude may run the judge, and only the judge.
  const judged = claude.build({ prompt: 'x', cwd: '.', fullAuto: false, testCommand: 'npm test' }).args;
  assert.deepEqual(judged.slice(judged.indexOf('--allowedTools'), judged.indexOf('--allowedTools') + 3), [
    '--allowedTools',
    'Bash(npm test)',
    'PowerShell(npm test)',
  ]);
  assert.ok(!claude.build({ prompt: 'x', cwd: '.', fullAuto: true, testCommand: 'npm test' }).args.includes('--allowedTools'));
});

test('codex: sums usage over turns and keeps the last agent message', () => {
  const out = [
    '{"type":"thread.started","thread_id":"t1"}',
    'some non-json warning line',
    '{"type":"item.completed","item":{"id":"1","type":"agent_message","text":"Looking."}}',
    '{"type":"turn.completed","usage":{"input_tokens":1000,"cached_input_tokens":200,"output_tokens":50}}',
    '{"type":"item.completed","item":{"id":"2","type":"agent_message","text":"Done, tests pass."}}',
    '{"type":"turn.completed","usage":{"input_tokens":3000,"cached_input_tokens":900,"output_tokens":150}}',
  ].join('\n');
  assert.deepEqual(codex.parse(out), { inputTokens: 4000, outputTokens: 200, turns: 2, summary: 'Done, tests pass.' });
  const inv = codex.build({ prompt: 'p', cwd: '.', fullAuto: false });
  assert.deepEqual(inv.args.slice(-1), ['-']);
  assert.ok(inv.args.includes('workspace-write'));
});

test('codex: surfaces the reason a turn failed', () => {
  const out = [
    '{"type":"thread.started","thread_id":"t"}',
    '{"type":"error","message":"The \'x-model\' model is not supported when using Codex with a ChatGPT account."}',
    '{"type":"turn.failed","error":{"message":"The \'x-model\' model is not supported when using Codex with a ChatGPT account."}}',
  ].join('\n');
  const u = codex.parse(out);
  assert.equal(u.reportedError, true);
  assert.match(u.errorMessage!, /not supported/);
});

test('opencode: sums per-step cost and tokens', () => {
  const out = [
    '{"type":"step_finish","part":{"type":"step-finish","cost":0.01,"tokens":{"input":500,"output":40}}}',
    '{"type":"text","part":{"type":"text","text":"All good"}}',
    '{"type":"step_finish","part":{"type":"step-finish","cost":0.02,"tokens":{"input":700,"output":60}}}',
  ].join('\n');
  const u = opencode.parse(out);
  assert.equal(u.turns, 2);
  assert.ok(Math.abs(u.costUsd! - 0.03) < 1e-9);
  assert.equal(u.inputTokens, 1200);
  assert.equal(u.outputTokens, 100);
  assert.equal(u.summary, 'All good');
});

test('gemini: sums tokens across models', () => {
  const out = JSON.stringify({
    response: 'Patched.',
    stats: { models: { 'gemini-pro': { tokens: { prompt: 900, candidates: 90 } }, flash: { tokens: { prompt: 100, candidates: 10 } } } },
  });
  assert.deepEqual(gemini.parse(out), { summary: 'Patched.', inputTokens: 1000, outputTokens: 100 });
});

test('generic: falls back to the last lines of plain text', () => {
  assert.equal(genericUsage('line1\nline2\n').summary, 'line1\nline2');
  assert.equal(genericUsage('{"result":"ok","cost_usd":0.5,"usage":{"prompt_tokens":10,"completion_tokens":2}}').costUsd, 0.5);
});

test('custom: placeholders and stdin mode', () => {
  const a = customAdapter('z', { command: 'zcode', args: ['run', '--model', '{model}', '{prompt}'], fullAutoArgs: ['--yes'] });
  assert.deepEqual(a.build({ prompt: 'hi there', cwd: '.', fullAuto: true, model: 'm1' }).args, ['--yes', 'run', '--model', 'm1', 'hi there']);
  // An empty {model} placeholder is dropped rather than passed as "".
  assert.deepEqual(a.build({ prompt: 'p', cwd: '.', fullAuto: false }).args, ['run', '--model', 'p']);
  const s = customAdapter('s', { command: 'x', promptVia: 'stdin' });
  assert.deepEqual(s.build({ prompt: 'p', cwd: '.', fullAuto: false }), { args: [], stdin: 'p', env: undefined });
});

test('parseDuration', () => {
  assert.equal(parseDuration('90s', 0), 90_000);
  assert.equal(parseDuration('20m', 0), 1_200_000);
  assert.equal(parseDuration('1.5h', 0), 5_400_000);
  assert.equal(parseDuration(undefined, 42), 42);
  assert.throws(() => parseDuration('soon', 0));
});

function r(agent: string, status: AgentRunResult['status'], durationMs: number, costUsd?: number, run = 1): AgentRunResult {
  return {
    agent,
    displayName: agent,
    run,
    status,
    durationMs,
    usage: { costUsd },
    agentExitCode: 0,
    test: status === 'skipped' ? undefined : { passed: status === 'passed', exitCode: 0, durationMs: 1, outputTail: '', timedOut: false },
    diff: { filesChanged: 1, insertions: 1, deletions: 0, files: ['a'] },
  };
}

test('rank: passing beats failing, then cheaper, then faster; skipped last', () => {
  const s = summarize([
    r('slowfail', 'failed', 10, 0.01),
    r('skipme', 'skipped', 0),
    r('pricey', 'passed', 10, 2),
    r('cheap', 'passed', 50, 0.5),
  ]);
  assert.deepEqual(
    s.map((x) => [x.agent, x.rank]),
    [
      ['cheap', 1],
      ['pricey', 2],
      ['slowfail', 3],
      ['skipme', undefined],
    ],
  );
  assert.equal(winner(s)?.agent, 'cheap');
});

test('rank: an agent that reports no cost is not punished for it; time decides', () => {
  // Codex on a ChatGPT plan reports tokens but no dollars.
  const s = summarize([r('claude', 'passed', 70, 0.57), r('codex', 'passed', 40), r('crash', 'error', 1)]);
  assert.deepEqual(
    s.map((x) => x.agent),
    ['codex', 'claude', 'crash'],
  );
  assert.equal(winner(s)?.agent, 'codex');
});

test('rank: pass rate across several runs', () => {
  const s = summarize([r('a', 'passed', 10, 1, 1), r('a', 'failed', 10, 1, 2), r('b', 'passed', 30, 1, 1), r('b', 'passed', 30, 1, 2)]);
  assert.equal(s[0]!.agent, 'b');
  assert.equal(s[1]!.passes, 1);
  assert.equal(winner(summarize([r('a', 'failed', 1, 1)])), undefined);
});
