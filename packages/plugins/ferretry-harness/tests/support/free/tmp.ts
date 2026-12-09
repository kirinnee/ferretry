import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'bun:test';

const made: string[] = [];

/** A scratch directory removed after the test. */
export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-free-'));
  made.push(dir);
  return dir;
}

export function cleanScratch(): void {
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });
}
