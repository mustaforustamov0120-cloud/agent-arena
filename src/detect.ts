import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ProjectGuess {
  /** e.g. "npm test", "pytest -q", "go test ./..." */
  test?: string;
  /** Installs dependencies in a fresh checkout, e.g. "npm ci". */
  setup?: string;
  /** What we found, for the user: "Node project (npm)". */
  kind?: string;
}

const NPM_DEFAULT_TEST = /no test specified/;

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function has(root: string, ...names: string[]): boolean {
  return names.some((n) => existsSync(join(root, n)));
}

function node(root: string): ProjectGuess | undefined {
  const pkg = readJson(join(root, 'package.json'));
  if (!pkg) return undefined;
  const pm = has(root, 'pnpm-lock.yaml')
    ? 'pnpm'
    : has(root, 'yarn.lock')
      ? 'yarn'
      : has(root, 'bun.lock', 'bun.lockb')
        ? 'bun'
        : 'npm';
  const scripts = (pkg.scripts ?? {}) as Record<string, string>;
  const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) };
  const install: Record<string, string> = {
    npm: has(root, 'package-lock.json', 'npm-shrinkwrap.json') ? 'npm ci' : 'npm install',
    pnpm: 'pnpm install --frozen-lockfile',
    yarn: 'yarn install',
    bun: 'bun install',
  };
  const testScript = scripts.test && !NPM_DEFAULT_TEST.test(scripts.test);
  return {
    kind: `Node project (${pm})`,
    // `bun test` is bun's own runner, not the "test" script.
    test: testScript ? (pm === 'bun' ? 'bun run test' : `${pm} test`) : undefined,
    setup: Object.keys(deps).length ? install[pm] : undefined,
  };
}

function python(root: string): ProjectGuess | undefined {
  const marker = has(root, 'pyproject.toml', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', 'requirements.txt');
  const testDir = ['tests', 'test'].find((d) => existsSync(join(root, d)));
  const testFiles = (dir: string) => {
    try {
      return readdirSync(dir).some((f) => /^test_.*\.py$|_test\.py$/.test(f));
    } catch {
      return false;
    }
  };
  if (!marker && !testFiles(root) && !(testDir && testFiles(join(root, testDir)))) return undefined;
  if (!testDir && !testFiles(root)) return { kind: 'Python project' };
  return { kind: 'Python project', test: 'python -m pytest -q' };
}

/** Guess how to install and test the repo, so `devarena "task"` works with no flags in common projects. */
export function detectProject(root: string): ProjectGuess {
  if (has(root, 'package.json')) return node(root) ?? {};
  if (has(root, 'go.mod')) return { kind: 'Go module', test: 'go test ./...' };
  if (has(root, 'Cargo.toml')) return { kind: 'Rust crate', test: 'cargo test' };
  return python(root) ?? {};
}

const TEST_PATH = [
  /(^|\/)(tests?|__tests__|specs?|e2e)\//i,
  /\.(test|spec)\.[^/]+$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_(test|spec)\.(go|py|rb|exs?|rs|kt|java|php)$/i,
  /(^|\/)[^/]+Tests?\.(java|kt|cs|swift)$/,
  /(^|\/)conftest\.py$/i,
];

/** Files named in the test command itself, e.g. "node check.mjs" -> check.mjs. */
function filesInCommand(testCommand: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const tok of (testCommand ?? '').split(/\s+/)) {
    const t = tok.replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (/\.[a-z0-9]+$/i.test(t) && !t.startsWith('-')) out.add(t);
  }
  return out;
}

/** Is this repo path a test file (part of the judge)? Paths use forward slashes, relative to the repo root. */
export function isTestFile(path: string, testCommand?: string): boolean {
  const p = path.replace(/\\/g, '/');
  return TEST_PATH.some((re) => re.test(p)) || filesInCommand(testCommand).has(p);
}
