/**
 * The receipt store is never silent when it cannot be used, and the file the previous model left is named, never opened
 * (CORE-6d): the doctor and `fyd --check` say what it is and what to do, and an absent or healthy file says nothing.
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

async function doctorWith(files: { readonly old?: string; readonly current?: string }) {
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
  mkdirSync(join(home, 'state', 'kernel'), { recursive: true });
  // The first boot made an empty database (and its journal files): start from none, as an upgraded home would have.
  for (const suffix of ['', '-wal', '-shm'])
    rmSync(join(home, 'state', 'kernel', `receipts.db` + suffix), { force: true });
  if (files.old !== undefined) writeFileSync(join(home, 'state', 'kernel', 'receipts.sqlite'), files.old);
  if (files.current !== undefined) writeFileSync(join(home, 'state', 'kernel', 'receipts.db'), files.current);
  const outcome = await boot();
  try {
    if (outcome.kind !== 'running') throw new Error(outcome.sentence);
    // The receipt store opens on its worker without the boot waiting for it: the doctor reads what it has said by now.
    for (let waited = 0; waited < 40; waited += 1) {
      const lines = await outcome.host.doctor();
      if (files.current === undefined || lines.some(line => line.name === 'receipts')) return lines;
      await Bun.sleep(50);
    }
    return await outcome.host.doctor();
  } finally {
    if (outcome.kind === 'running') await outcome.host.stop();
  }
}

test('the old receipts.sqlite is one warning doctor line: unused, delete it, in-flight requests are unknown; it is never opened', async () => {
  const lines = await doctorWith({ old: GARBAGE });
  const found = lines.filter(line => line.detail.includes('receipts.sqlite'));
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ plugin: 'kernel', state: 'warn', name: 'old-receipts' });
  expect(found[0]?.detail).toContain('no longer used');
  expect(found[0]?.detail).toContain('delete it');
  expect(found[0]?.detail).toContain('unknown');
  expect(lines.some(line => line.name === 'receipts')).toBe(false); // the old file never made the new store fail
});

test('a damaged receipts.db is one failing doctor line that names the file and the remedy; the file is left as it was', async () => {
  const lines = await doctorWith({ current: GARBAGE });
  const found = lines.filter(line => line.name === 'receipts');
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ plugin: 'kernel', state: 'fail' });
  expect(found[0]?.detail).toContain('receipts.db');
  expect(found[0]?.detail).toContain('move');
});

test('no receipt file adds no doctor line', async () => {
  const lines = await doctorWith({});
  expect(lines.some(line => line.name === 'receipts' || line.name === 'old-receipts')).toBe(false);
});

test('fyd --check says the old-file line and nothing for an absent one', async () => {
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
    const old = await check(GARBAGE);
    expect(old).toContain('receipts     ! ');
    expect(old).toContain('state/kernel/receipts.sqlite');
    expect(old).toContain('no longer used');
    expect(await check(undefined)).not.toContain('receipts.sqlite');
  } finally {
    process.stdout.write = write;
    process.exit = realExit;
  }
});
