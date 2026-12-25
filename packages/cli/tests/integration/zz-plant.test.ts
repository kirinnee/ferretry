import { expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { bootRealDaemon } from './support/zz-real-daemon.ts';

setDefaultTimeout(300_000);
const ROOT = join(import.meta.dir, '../../../..');
test('the planted home is read by the daemon', async () => {
  const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: 'work: on\nplugins:\n  loops: on\n' });
  try {
    await daemon.halt();
    const plant = (...args: string[]) => Bun.spawnSync([process.execPath, 'scripts/zz-plant-old-loops.ts', ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
    const done = plant(daemon.home, 'fx-lead');
    console.log(`PL planted: ${done.stdout.toString().trim()} ${done.stderr.toString().trim()}`);
    expect(done.exitCode).toBe(0);
    await daemon.program(ROOT);
    await Bun.sleep(35_000);
    for (const task of ['F901', 'F902', 'F903']) {
      const show = await daemon.fy('owner', ['round', 'show', task]);
      const status = await daemon.fy('owner', ['round', 'status', task]);
      console.log(`PL ${task}: show ${String(show.code)} "${show.out.split('\n')[0]}"; status ${String(status.code)} "${status.out.split('\n')[0]}"`);
      expect(show.code).toBe(0);
    }
  } finally { await daemon.dispose(); }
});
