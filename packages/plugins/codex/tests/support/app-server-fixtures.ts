import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The recordings under `tests/fixtures/app-server-0.174.0/`: what the pinned `codex app-server` wrote, one JSON line each. */
export type AppServerFixture = 'stream' | 'interrupt' | 'approval-decline';

/** Every raw line of a recording, in the order the server wrote them (the first three are the replies to our own requests). */
export function fixtureLines(name: AppServerFixture): string[] {
  return readFileSync(join(import.meta.dir, '..', 'fixtures', 'app-server-0.174.0', `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(line => line.trim() !== '');
}
