# 🏟 agent-arena

**Which AI coding agent is best — on *your* codebase?**
Give Claude Code, Codex, OpenCode, Cursor and Gemini CLI the exact same task, from the exact same commit, and let your own tests pick the winner.

```sh
npx devarena "Fix the flaky date parser test"
```

Public benchmarks tell you how agents do on someone else's repo. agent-arena tells you how they do on yours: your stack, your conventions, your weird build. You get pass/fail, wall time, cost, tokens, the full diff of every attempt, and a report you can share.

<!-- TODO: screenshot of a real report.html + a terminal GIF of a race -->

```
🏟  agent-arena 0.2.0 · tiny-invoice
   judge: npm test (detected)

✓ Baseline: the test fails on the untouched code, as it should.
✔ claude  passed   1m 14s · 7 steps
⠹ codex   working  2:41 · 14 steps · run npm test

    Agent        Model            Result   Time    Cost   Tokens  Lines
──  ───────────  ───────────────  ───────  ──────  ─────  ──────  ─────
🥇  Claude Code  claude-opus-5-5  ✅ pass  1m 14s  $0.58  377.5k  ±45
🥈  Codex CLI    gpt-6.2-sol      ✅ pass  2m 54s  —      254.8k  ±65

🏆 Claude Code wins.
Report:   .arena/2026-12-15T15-58-32/report.html
Keep it:  devarena apply claude
```

## Why

- **Stop arguing, start measuring.** "Claude vs Codex" threads are opinions. A race on your repo is data.
- **Pick what to pay for.** Cost per *passing* task beats cost per token.
- **Keep the best fix.** Every attempt is saved as a patch; `agent-arena apply <agent>` lands the winner in your checkout.
- **Fair by construction.** Same prompt, same commit, isolated git worktrees, same judge. Agents can't win by editing the tests, and an agent that reports no cost (a ChatGPT plan) isn't ranked below one that does.
- **Watch it happen.** A live board shows what every agent is doing right now: the command it runs, the file it edits, the clock.

## Quick start

```sh
# 1. See which agents you have
npx devarena doctor

# 2. Race them (inside any git repo). The test command and dependency install are detected.
npx devarena "Add input validation to POST /signup"

# 3. Like the winner's change? Keep it.
npx devarena apply claude
```

Requires Node 20+, git, and at least one agent CLI installed and logged in.
Each agent uses your own account or API key; agent-arena never sees your keys.

## Supported agents

| id | Agent | How it's called | Cost reported |
|---|---|---|---|
| `claude` | Claude Code | `claude -p --output-format stream-json` | ✅ |
| `codex` | OpenAI Codex CLI | `codex exec --json` | tokens only |
| `opencode` | OpenCode | `opencode run --format json` | ✅ |
| `cursor` | Cursor CLI *(experimental)* | `cursor-agent -p --output-format json` | best effort |
| `gemini` | Gemini CLI *(experimental)* | `gemini -p --output-format json` | tokens only |
| *anything* | Your agent | `arena.config.json` | best effort |

By default every installed built-in agent races. Pick some with `--agents claude,codex`.

### Bring your own agent

Antigravity, Z Code, Aider, Goose, an internal tool: anything with a headless mode can race. Add it to `arena.config.json` in your repo:

```json
{
  "test": "npm test",
  "setup": "npm ci",
  "customAgents": {
    "aider": {
      "command": "aider",
      "args": ["--yes-always", "--no-auto-commits", "--message", "{prompt}"]
    },
    "my-agent": {
      "command": "my-agent",
      "args": ["run", "--model", "{model}", "{prompt}"],
      "fullAutoArgs": ["--yes"],
      "displayName": "My Agent"
    }
  }
}
```

`{prompt}` and `{model}` are filled in for you; use `"promptVia": "stdin"` to pipe the prompt instead. If the agent prints JSON with a cost or token count, agent-arena picks it up. Check your agent's docs for its exact non-interactive flags.

## How a race works

1. Records `HEAD`. Uncommitted changes are **not** included (you'll get a warning).
2. Finds the judge and the install step if you didn't give them: `npm test` / `pnpm test` / `yarn test` with `npm ci` & co., `python -m pytest -q`, `go test ./...`, `cargo test`. `devarena doctor` shows what it found.
3. **Baseline:** runs the test on the untouched commit. If it already passes, you're told the race can't tell agents apart.
4. For each agent, creates a fresh `git worktree` from that commit in your temp folder, and runs the setup there.
5. Runs all agents at the same time (`--sequential` for one at a time), each with the task and a time limit. Every agent is told which command will judge it.
6. **Test guard:** if an agent changed or deleted existing test files, those edits are reverted before judging and flagged in the report (`--allow-test-edits` when the task really is about the tests).
7. Runs the test in each worktree and captures the full diff.
8. Ranks agents: **most passing runs → real attempts over crashes/timeouts → lowest average cost (only when every agent reports one) → fastest median time.**
   Without a test, "finished cleanly" stands in for "passed".
6. Writes everything to `.arena/<timestamp>/` (kept out of `git status` automatically):
   - `report.html` — the shareable report
   - `results.md` — a Markdown table for PRs, issues, Reddit, X
   - `results.json` — raw data
   - `<agent>.patch`, `<agent>.log` — every diff and every word each agent printed (the log is written live: `tail -f` it)

Your own checkout is never touched until you run `apply`.

## Options

```
-a, --agents <ids>      claude,codex,opencode,cursor,gemini or your own
-t, --test <cmd>        the judge (default: detected), e.g. "npm test", "pytest -q", "go test ./..."
-s, --setup <cmd>       run in each fresh worktree before the agent (default: detected, e.g. "npm ci")
    --no-setup          don't install dependencies in the worktrees
-n, --runs <n>          runs per agent; agents are non-deterministic, 3+ gives a fairer picture
    --timeout <d>       per-agent limit (default 20m)
    --test-timeout <d>  limit for setup and test (default 10m)
-m, --model <a=model>   per-agent model, repeatable: -m claude=opus -m codex=gpt-5.5
    --sequential        one agent at a time (default: all at once; use this if tests share a port)
    --allow-test-edits  judge with the agents' edits to existing tests instead of reverting them
    --no-baseline       skip the test run on the untouched code
    --full-auto         let agents run any shell command without asking
    --keep              keep the worktrees for poking around
    --raw-prompt        don't append the "you are running non-interactively" note
    --open              open the report when done

agent-arena list                 past races
agent-arena apply <agent>        apply an agent's patch from the latest race (--run <id> for older)
```

## Safety

By default agents run in their **safe** modes: Claude Code may edit files and run exactly the test
command, nothing else (`acceptEdits` plus one allowed command); Codex runs in its `workspace-write`
sandbox. So both can check their work against the judge without free rein over your machine.

`--full-auto` switches each agent to its "don't ask" mode (`--dangerously-skip-permissions`,
`--dangerously-bypass-approvals-and-sandbox`, `--force`, `--yolo`). The agent can then run
**any command on your machine**. Use it in a VM, a dev container or a throwaway cloud box.

agent-arena itself has no telemetry and makes no network calls. The agents talk to their own providers as usual.

## Fairness notes

- Every agent gets the identical prompt plus identical lines naming the test command and telling it not to ask questions.
- The report shows the model each agent used (from `--model`, the agent's own output, or Codex's `config.toml`), so "Claude vs Codex" says which Claude and which Codex.
- Agents bring their own config (`CLAUDE.md`, `AGENTS.md`, rules, MCP servers). That's on purpose: you're testing your real setup. Use `--raw-prompt` and clean configs for a lab-style comparison.
- Cost is what the agent reports. Subscription plans (Claude Max, ChatGPT Pro) may show API-equivalent prices or none at all.
- One run is an anecdote. Use `--runs 3` or more before drawing conclusions.

## Roadmap

- [ ] GitHub Action: race agents on an issue, post the table as a comment
- [ ] More built-in adapters (Aider, Goose, Amp, Copilot CLI)
- [ ] Task suites: run a folder of tasks, get a leaderboard for your repo
- [ ] LLM-as-judge for tasks without tests, alongside the diff
- [ ] Price tables for agents that report tokens only
- [x] Live progress board, test guard, baseline run, auto-detected test & setup (0.2)

## Contributing

New adapters are one small file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
