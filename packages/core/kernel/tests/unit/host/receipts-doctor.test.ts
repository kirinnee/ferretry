/**
 * An unusable receipt file is never silent (CORE-6b r1 B4): the doctor and `fyd --check` each say a line that names
 * `state/kernel/receipts.sqlite` and the remedy, and a good or absent file says nothing.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionPort } from '../../../contract/bound.ts';
import { runCheck } from '../../../host/check-run.ts';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { recordingAdmission } from './fixtures.ts';

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const gate = definePlugin({
  id: 'gate',
  title: 'Gate',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { admission: AdmissionPort },
});

const GARBAGE = 'this is not a receipt database, only text long enough to fill a header block '.repeat(3);

async function doctorWith(receipts: string | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'receipts-doctor-'));
  scratch.push(root);
  const home = join(root, 'home');
  const boot = () =>
    bootHost({
      home,
      version: '5.0.0',
      adapters: {
        ...realAdapters(home, () => undefined, { binary: 'fy' }),
        clock: fixedClock(),
        homeLock: async () => ({ release: async () => {} }),
      },
      implementations: [implementDaemon(gate, { build: () => ({ provides: { admission: recordingAdmission() } }) })],
    });
  const first = await boot();
  if (first.kind !== 'running') throw new Error(first.sentence);
  await first.host.stop();
  if (receipts !== undefined) {
    mkdirSync(join(home, 'state', 'kernel'), { recursive: true });
    writeFileSync(join(home, 'state', 'kernel', 'receipts.sqlite'), receipts);
  }
  const outcome = await boot();
  try {
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    return await outcome.host.doctor();
  } finally {
    if (outcome.kind === 'running') await outcome.host.stop();
  }
}

test('a corrupt receipt file is one failing doctor line that names the file and the remedy', async () => {
  const lines = await doctorWith(GARBAGE);
  const found = lines.filter(line => line.detail.includes('receipts.sqlite'));
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ plugin: 'kernel', state: 'fail' });
  expect(found[0]?.detail).toContain('state/kernel/receipts.sqlite');
  expect(found[0]?.detail).toContain('move');
  expect(found[0]?.detail).toContain('read the board');
});

test('no receipt file, or a good one, adds no doctor line', async () => {
  expect((await doctorWith(undefined)).some(line => line.detail.includes('receipts.sqlite'))).toBe(false);
});

test('fyd --check says the same line for a corrupt receipt file and nothing for an absent one', async () => {
  const written: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const realExit = process.exit;
  process.exit = (() => undefined) as unknown as typeof process.exit;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  const check = async (receipts: string | undefined): Promise<string> => {
    const root = mkdtempSync(join(tmpdir(), 'receipts-check-'));
    scratch.push(root);
    const home = join(root, 'home');
    if (receipts !== undefined) {
      mkdirSync(join(home, 'state', 'kernel'), { recursive: true });
      writeFileSync(join(home, 'state', 'kernel', 'receipts.sqlite'), receipts);
    }
    written.length = 0;
    await runCheck({
      home,
      host: '127.0.0.1',
      port: 0,
      daemonName: 'fyd',
      version: '5.0.0',
      loadImplementations: async () => [],
    });
    return written.join('');
  };
  try {
    const bad = await check(GARBAGE);
    expect(bad).toContain('receipts     ! ');
    expect(bad).toContain('state/kernel/receipts.sqlite');
    expect(await check(undefined)).not.toContain('receipts.sqlite');
  } finally {
    process.stdout.write = write;
    process.exit = realExit;
  }
});
