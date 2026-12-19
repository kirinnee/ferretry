/** CORE-70: `fy doctor` says how far the background state check is once, on both doctor surfaces, never twice. */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { implementDaemon, definePlugin } from '../../../manifest/index.ts';
import { AdmissionPort } from '../../../contract/bound.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { DoctorReportSchema } from '../../../contract/doctor.ts';
import { recordingAdmission, request } from './fixtures.ts';

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});

test('the state-check progress line is in the doctor exactly once while the walk has not finished', async () => {
  const root = await mkdtemp(`${tmpdir()}/state-check-doctor-`);
  const home = `${root}/home`;
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    adapters: {
      ...realAdapters(home, () => undefined, { binary: 'fy' }),
      clock: fixedClock(),
      homeLock: async () => ({ release: async () => {} }),
    },
    implementations: [implementDaemon(gate, { build: () => ({ provides: { admission: recordingAdmission() } }) })],
  });
  try {
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    const lines = await outcome.host.doctor();
    const said = lines.filter(line => line.detail.startsWith('state check:'));
    // The walk starts after listen under the Pacer: right after boot it has not finished, and it says so once.
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ plugin: 'kernel', state: 'warn' });
    // GET /v1/doctor (what `fy doctor` prints) is the other surface: once there too.
    const response = await outcome.host.dispatch(request('GET', '/v1/doctor'));
    const report = DoctorReportSchema.parse(JSON.parse(response.body));
    expect(report.checks.filter(check => check.summary.startsWith('state check:'))).toHaveLength(1);
  } finally {
    if (outcome.kind === 'running') await outcome.host.stop();
    await rm(root, { recursive: true, force: true });
  }
});
