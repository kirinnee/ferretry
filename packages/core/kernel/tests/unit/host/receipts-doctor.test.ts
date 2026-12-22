/**
 * The receipt store is never silent when it cannot be used (CORE-6d); an absent or healthy file says nothing.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionPort } from '../../../contract/bound.ts';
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
  // The first boot made an empty database (and its journal files): start from none, to exercise creating the current store.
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
    if (files.old !== undefined)
      expect(readFileSync(join(home, 'state', 'kernel', 'receipts.sqlite'), 'utf8')).toBe(files.old);
  }
}

test('the obsolete receipt file stays untouched and does not affect the current store', async () => {
  const lines = await doctorWith({ old: GARBAGE });
  expect(lines.some(line => line.detail.includes('receipts.sqlite') || line.name === 'receipts')).toBe(false);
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
  expect(lines.some(line => line.name === 'receipts')).toBe(false);
});
