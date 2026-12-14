import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOOL_NAME = 'agent-arena';

function readVersion(): string {
  // dist/src/version.js -> package.json two levels up
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ['../../package.json', '../package.json']) {
    try {
      return (JSON.parse(readFileSync(join(here, rel), 'utf8')) as { version: string }).version;
    } catch {
      /* try next */
    }
  }
  return '0.0.0';
}

export const TOOL_VERSION = readVersion();
export const HOMEPAGE = 'https://github.com/mustaforustamov0120-cloud/agent-arena';
