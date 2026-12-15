# Changelog

## 0.2.0

- **Live board.** See what every agent is doing while it works: the command it runs, the file it edits, its step count and clock. Plain progress lines in CI or when piped.
- **Test guard.** Edits to existing test files are reverted before judging and flagged in every report. `--allow-test-edits` turns it off.
- **Baseline run.** The test runs on the untouched commit first; you're warned if it already passes.
- **Auto-detected judge and setup.** `npm test`/`pnpm`/`yarn`/`bun`, `pytest`, `go test`, `cargo test`, and the matching dependency install in every worktree. `--no-setup` to skip.
- **Fairer ranking.** Cost breaks ties only when every agent reports one, so Codex on a ChatGPT plan is no longer ranked below an agent that reports dollars.
- **Claude can run the judge in safe mode.** It gets permission for exactly the test command, as Codex can inside its sandbox. Every agent is told which command judges it.
- **Models in the report.** Each agent's model, plus its number of steps.
- **Ctrl+C** stops the agents, removes the worktrees and keeps the partial results. Press it again to quit at once.
- Agents run in parallel by default (`--sequential` for one at a time). Agent logs are written live.

## 0.1.1

- First release from GitHub Actions with npm Trusted Publishing and provenance.

## 0.1.0

- First release.
