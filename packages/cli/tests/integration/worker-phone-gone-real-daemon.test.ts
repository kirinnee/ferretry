import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LEAD, WORKER, type WorkerComputer, workerComputer } from './support/worker-computer.ts';

/** THE PHONE THAT SAID YES IS TAKEN AWAY WHILE NO DAEMON RUNS, whole (`support/worker-computer.ts`), with the real `fy`. */
setDefaultTimeout(120_000);

let it: WorkerComputer;
beforeAll(async () => {
  it = await workerComputer();
});
afterAll(async () => await it?.dispose());

const remote = async () => await it.daemon.fy(LEAD, ['remote', 'run', 'office-box', '--', 'echo', 'from-there']);

test('a yes outlives the daemon, and not the phone it came from', async () => {
  await it.ask();
  expect(await it.sayYes()).toMatchObject({ kind: 'allowed' });
  await it.daemon.again();
  await it.until('the worker again', async () => (await it.view()).workers.length === 1);
  expect(await remote()).toMatchObject({ code: 0, out: expect.stringContaining('from-there') });

  await it.daemon.again(async () => {
    const path = join(it.daemon.home, 'state/access/devices.json');
    const kept = JSON.parse(await readFile(path, 'utf8'));
    kept.devices = kept.devices.filter((device: { id: string }) => device.id === WORKER);
    await writeFile(path, JSON.stringify(kept));
  });
  const view = async () => JSON.parse((await it.daemon.call('GET', '/v1/worker-access')).text);
  await it.until('the worker once more', async () => (await view()).workers.length === 1);
  expect((await view()).grants).toEqual([]);
  const refused = await remote();
  expect([refused.code, refused.out]).toEqual([125, '']);
});
