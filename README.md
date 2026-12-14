# 🏟 agent-arena

**Which AI coding agent is best — on *your* codebase?**
Give Claude Code, Codex, OpenCode, Cursor and Gemini CLI the exact same task, from the exact same commit, and let your own tests pick the winner.

```sh
npx agentarena "Fix the flaky date parser test" --test "npm test"
```

Public benchmarks tell you how agents do on someone else's repo. agent-arena tells you how they do on yours: your stack, your conventions, your weird build. You get pass/fail, wall time, cost, tokens, the full diff of every attempt, and a report you can share.

<!-- TODO: screenshot of a real report.html + a terminal GIF of a race -->

```
    Agent        Result     Time    Cost   Tokens  Lines
──  ───────────  ─────────  ──────  ─────  ──────  ─────
🥇  Claude Code  ✅ pass    3m 11s  $0.58  544.4k  ±8
🥈  ...

🏆 Claude Code wins.
Report:   .arena/2026-12-14T02-28-26/report.html
Keep it:  agent-arena apply claude
```

## Why

- **Stop arguing, start measuring.** "Claude vs Codex" threads are opinions. A race on your repo is data.
- **Pick what to pay for.** Cost per *passing* task beats cost per token.
- **Keep the best fix.** Every attempt is saved as a patch; `agent-arena apply <agent>` lands the winner in your checkout.
- **Fair by construction.** Same prompt, same commit, isolated git worktrees, same judge.

## Quick start

```sh
# 1. See which agents you have
npx agentarena doctor

# 2. Race them (inside any git repo)
npx agentarena "Add input validation to POST /signup" --test "npm test"

# 3. Like the winner's change? Keep it.
npx agentarena apply claude
```

Requires Node 20+, git, and at least one agent CLI installed and logged in.
Each agent uses your own account or API key; agent-arena never sees your keys.

## Supported agents

| id | Agent | How it's called | Cost reported |
|---|---|---|---|
| `claude` | Claude Code | `claude -p --output-format json` | ✅ |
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
2. For each agent, creates a fresh `git worktree` from that commit in your temp folder.
3. Runs `--setup` (e.g. `npm ci`), then the agent with your task, with a time limit.
4. Runs `--test` in the agent's worktree and captures the full diff.
5. Ranks agents: **most passing runs → real attempts over crashes/timeouts → lowest average cost → fastest median time.**
   Without `--test`, "finished cleanly" stands in for "passed".
6. Writes everything to `.arena/<timestamp>/` (kept out of `git status` automatically):
   - `report.html` — the shareable report
   - `results.md` — a Markdown table for PRs, issues, Reddit, X
   - `results.json` — raw data
   - `<agent>.patch`, `<agent>.log` — every diff and every word each agent printed

Your own checkout is never touched until you run `apply`.

## Options

```
-a, --agents <ids>      claude,codex,opencode,cursor,gemini or your own
-t, --test <cmd>        the judge, e.g. "npm test", "pytest -q", "go test ./..."
-s, --setup <cmd>       run in each fresh worktree before the agent, e.g. "npm ci"
-n, --runs <n>          runs per agent; agents are non-deterministic, 3+ gives a fairer picture
    --timeout <d>       per-agent limit (default 20m)
    --test-timeout <d>  limit for setup and test (default 10m)
-m, --model <a=model>   per-agent model, repeatable: -m claude=opus -m codex=gpt-5.5
-p, --parallel          run agents at the same time (watch out for tests that share ports)
    --full-auto         let agents run any shell command without asking
    --keep              keep the worktrees for poking around
    --raw-prompt        don't append the "you are running non-interactively" note
    --open              open the report when done

agent-arena list                 past races
agent-arena apply <agent>        apply an agent's patch from the latest race (--run <id> for older)
```

## Safety

By default agents run in their **safe** modes: Claude Code may edit files but not run commands
(`acceptEdits`), Codex runs in its `workspace-write` sandbox. That's enough for many tasks, but
an agent that can't run your tests can't check its own work.

`--full-auto` switches each agent to its "don't ask" mode (`--dangerously-skip-permissions`,
`--dangerously-bypass-approvals-and-sandbox`, `--force`, `--yolo`). The agent can then run
**any command on your machine**. Use it in a VM, a dev container or a throwaway cloud box.

agent-arena itself has no telemetry and makes no network calls. The agents talk to their own providers as usual.

## Fairness notes

- Every agent gets the identical prompt plus one identical line telling it not to ask questions.
- Agents bring their own config (`CLAUDE.md`, `AGENTS.md`, rules, MCP servers). That's on purpose: you're testing your real setup. Use `--raw-prompt` and clean configs for a lab-style comparison.
- Cost is what the agent reports. Subscription plans (Claude Max, ChatGPT Pro) may show API-equivalent prices or none at all.
- One run is an anecdote. Use `--runs 3` or more before drawing conclusions.

## Roadmap

- [ ] GitHub Action: race agents on an issue, post the table as a comment
- [ ] More built-in adapters (Aider, Goose, Amp, Copilot CLI)
- [ ] Task suites: run a folder of tasks, get a leaderboard for your repo
- [ ] LLM-as-judge for tasks without tests, alongside the diff
- [ ] Price tables for agents that report tokens only

## Contributing

New adapters are one small file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
