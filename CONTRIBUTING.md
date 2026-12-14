# Contributing

Thanks for helping. The most useful contributions right now:

1. **A new agent adapter.** One file in `src/adapters/`, registered in `src/adapters/index.ts`.
   An adapter says how to call the agent headlessly (`build`) and how to read cost and tokens
   from its output (`parse`). Add a parser test in `test/parsers.test.ts` with a real
   (anonymized) sample of the agent's output.
2. **Fixes to an existing parser** when an agent changes its output format. Please include
   the agent's version and a sample line.
3. **Bug reports** with your OS, Node version, `agent-arena doctor` output and the `.log`
   file from `.arena/<race>/`.

## Develop

```sh
npm install
npm test          # builds, then runs unit and end-to-end tests with fake agents
node dist/src/cli.js doctor
```

The end-to-end test races small fake agents (plain Node scripts), so it needs no API keys
and costs nothing.

## Ground rules

- Keep it fair: every agent gets the same prompt, the same commit and the same test.
- Default to safe permissions. Anything that lets an agent run arbitrary commands goes behind `--full-auto`.
- No telemetry. Nothing leaves the user's machine except what the agents themselves send.

## Releasing (maintainers)

Releases go to npm as `devarena` through npm Trusted Publishing: no npm tokens live in this repo.

1. Bump the version: `npm version patch` (or `minor`), then `git push --follow-tags`.
2. Create a GitHub Release for that tag: `gh release create v0.1.1 --generate-notes`.
3. The `Release` workflow tests the code and *stages* the version on npm.
4. Approve it at npmjs.com → Staged Packages, with your 2FA. Only then does it go live.
