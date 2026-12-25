import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { CLAUDE_REABSORB_COMMAND } from '../../daemon/lib/harness/compaction.ts';

/**
 * How long the after-compaction hook takes when `fy agenda all` hangs, with the time measured, on a path that HAS a
 * `timeout` program and on one that has NONE (a Mac): the hook stops the command itself, so both end in about 4 seconds
 * and print today's sentence. Wall-clock claims live in this tier: they depend on the machine, not on the code.
 */
async function tools(withTimeout: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hook-time-'));
  const bin = join(dir, 'bin');
  await mkdir(bin);
  for (const tool of ['sh', 'sleep', 'mktemp', 'cat', 'rm', 'kill', 'printf', ...(withTimeout ? ['timeout'] : [])]) {
    for (const folder of ['/usr/bin', '/bin']) {
      try {
        await symlink(join(folder, tool), join(bin, tool));
        break;
      } catch {
        // not in this folder, or already there
      }
    }
  }
  await writeFile(join(bin, 'fy'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
  return bin;
}

async function run(path: string): Promise<{ code: number; ms: number; out: string }> {
  const started = performance.now();
  const child = Bun.spawn(['sh', '-c', CLAUDE_REABSORB_COMMAND], {
    env: { PATH: path, FY_SESSION_ID: 'sess-42' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, ms: performance.now() - started, out };
}

describe('the after-compaction hook when fy hangs', () => {
  for (const withTimeout of [true, false]) {
    it(`${withTimeout ? 'with' : 'without'} a timeout program on the path: today's sentence in under 6 seconds, exit 0`, async () => {
      const bin = await tools(withTimeout);
      try {
        const result = await run([bin].join(delimiter));
        expect(result.code).toBe(0);
        expect(result.out).toContain('Your rules and topics, if you have any');
        expect(result.ms).toBeGreaterThan(3_500);
        expect(result.ms).toBeLessThan(6_000);
      } finally {
        await rm(join(bin, '..'), { recursive: true, force: true });
      }
    }, 30_000);
  }
});
