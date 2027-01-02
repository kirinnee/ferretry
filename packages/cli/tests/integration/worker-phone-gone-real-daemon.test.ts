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
afterAll(async () => {
  // How a worker ends when it is told to has rows of its own, and waits for its older line.
  it?.worker.kill('SIGKILL');
  await it?.dispose();
});

const remote = async () => await it.daemon.fy(LEAD, ['remote', 'run', 'office-box', '--', 'echo', 'from-there']);

test('a yes that stood ends when the daemon starts again without the phone it came from', async () => {
  await it.ask();
  expect(await it.sayYes()).toMatchObject({ kind: 'allowed' });
  expect(await remote()).toMatchObject({ code: 0, out: expect.stringContaining('from-there') });

  await it.daemon.again(async () => {
    const path = join(it.daemon.home, 'state/access/devices.json');
    const kept = JSON.parse(await readFile(path, 'utf8'));
    kept.devices = kept.devices.filter((device: { id: string }) => device.id === WORKER);
    await writeFile(path, JSON.stringify(kept));
  });
  const view = async () => JSON.parse((await it.daemon.call('GET', '/v1/worker-access')).text);
  await it.until('the worker again', async () => (await view()).workers.length === 1);
  expect((await view()).grants).toEqual([]);
  const refused = await remote();
  expect([refused.code, refused.out]).toEqual([125, '']);
  // Of the true list of paired devices: a list that could not be read ends every yes too, and says something else.
  const log = async () => (await it.daemon.call('GET', '/v1/audit?limit=200')).text;
  await it.until('its end in the security log', async () => (await log()).includes('the yes came from'));
  expect(await log()).toContain('The device the yes came from was taken away.');
});
