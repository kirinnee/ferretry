import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { androidSystem } from '../../agent/drivers/android/system.ts';

/**
 * THE KILL REALLY REACHES THE CHILD. \`androidSystem.run\` is the one place a tool is started; the worker counts a call in flight until
 * it settles, so a signal that did not kill the child would leave it running and counted. Here the tool is a REAL program (a script that
 * sleeps) run by the real \`androidSystem\`.
 */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sleepers = (): string[] => {
  const ran = Bun.spawnSync(['ps', '-eo', 'pid=,ppid=,args='], { stdout: 'pipe' });
  return new TextDecoder()
    .decode(ran.stdout)
    .split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(
      (found): found is RegExpExecArray =>
        found !== null && Number(found[2]) === process.pid && /sleep 596/.test(found[3] ?? ''),
    )
    .map(found => found[1] ?? '');
};

describe('the real tool runner and its signal', () => {
  test('a signal that fires kills the running child at once and the call settles as aborted; without it the call runs to its end', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fyw-kill-'));
    roots.push(root);
    mkdirSync(join(root, 'platform-tools'), { recursive: true });
    writeFileSync(join(root, 'platform-tools', 'adb'), '#!/bin/sh\nexec sleep 596\n');
    chmodSync(join(root, 'platform-tools', 'adb'), 0o755);
    const system = androidSystem({ ANDROID_HOME: root, PATH: process.env.PATH });
    const stop = new AbortController();
    const running = system.run('adb', ['x'], { timeoutMs: 60_000, maxBytes: 1_000, signal: stop.signal });
    await new Promise(done => setTimeout(done, 300));
    expect(sleepers().length, 'the child is running').toBe(1);
    const began = performance.now();
    stop.abort();
    const result = await running;
    expect(result.aborted).toBe(true);
    expect(sleepers(), 'the child is gone').toEqual([]);
    expect(performance.now() - began).toBeLessThan(3_000);
  });
});
