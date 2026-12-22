/** A leftover `relay` setting in config/daemon.json is a standing doctor line while it is there, and never says its value. */
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { implementDaemon, definePlugin } from '../../../manifest/index.ts';
import { AdmissionPort } from '../../../contract/bound.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { recordingAdmission } from './fixtures.ts';
import { noWorkers } from './no-workers.ts';

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});
const PRIVATE = 'https://relay.private.example';
const SAYS = 'config/daemon.json holds a relay setting 5.0 ignores; the switch is config/connections.yaml';

async function doctorWith(daemonJson: string | undefined) {
  const root = await mkdtemp(`${tmpdir()}/legacy-relay-doctor-`);
  const home = `${root}/home`;
  const logged: string[] = [];
  const boot = () =>
    bootHost({
      home,
      version: '5.0.0',
      adapters: {
        ...realAdapters(home, record => void logged.push(JSON.stringify(record)), { binary: 'fy' }),
        workers: noWorkers,
        clock: fixedClock(),
        homeLock: async () => ({ release: async () => {} }),
      },
      implementations: [implementDaemon(gate, { build: () => ({ provides: { admission: recordingAdmission() } }) })],
    });
  const first = await boot();
  if (first.kind !== 'running') throw new Error(first.sentence);
  await first.host.stop();
  if (daemonJson !== undefined) {
    await mkdir(`${home}/config`, { recursive: true });
    await writeFile(`${home}/config/daemon.json`, daemonJson);
  }
  const outcome = await boot();
  try {
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    return { lines: await outcome.host.doctor(), logged: logged.join('\n') };
  } finally {
    if (outcome.kind === 'running') await outcome.host.stop();
    await rm(root, { recursive: true, force: true });
  }
}

test('a leftover relay block is one doctor warning with the remedy, and one boot line, without its value', async () => {
  const { lines, logged } = await doctorWith(`{"relay":{"url":"${PRIVATE}"}}`);
  const found = lines.filter(line => line.detail.includes('daemon.json'));
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ plugin: 'kernel', state: 'warn', detail: SAYS });
  expect(found[0]?.fix).toContain('config/connections.yaml');
  expect(JSON.stringify(lines) + logged).not.toContain(PRIVATE);
  expect(logged).toContain('holds a relay setting 5.0 ignores');
});

test('no daemon.json, or none holding a relay, adds no doctor line', async () => {
  for (const text of [undefined, '{"terminals":{}}'])
    expect((await doctorWith(text)).lines.some(line => line.detail.includes('daemon.json'))).toBe(false);
});
