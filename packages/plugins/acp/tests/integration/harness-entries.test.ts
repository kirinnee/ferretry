import { expect, test } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { err } from '@ferretry/std';
import { ACP_HARNESS_ENTRIES, AcpInstalledHarnessSchema } from '../../contract/harness-directory.ts';
import { HarnessEntries } from '../../daemon/adapters/harness-entries.ts';

const row = AcpInstalledHarnessSchema.parse({
  owner: 'part-1@machine',
  provenance: { source: 'fixture' },
  scope: { kind: 'machine' },
  entry: { key: 'example', title: 'Example', version: '1.0.0', command: ['agent', '--stdio'] },
});

test('the approved entry store uses the declared state and compare-and-swap witness, and re-reads durable revokes', async () => {
  let state: StatePort | undefined;
  const host = await testHost({
    plugins: [
      implementDaemon(
        definePlugin({
          id: 'acp',
          title: 'ACP entries test',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          data: { state: [ACP_HARNESS_ENTRIES] },
        }),
        {
          build({ kernel }) {
            state = kernel.state;
            return {};
          },
        },
      ),
    ],
  });
  try {
    if (state === undefined) throw new Error('kernel state missing');
    const subject = new HarnessEntries(state);
    await subject.hydrate();
    expect(subject.entries()).toEqual([]);
    expect(await subject.read('example')).toBeUndefined();
    await subject.replace('example', subject.fingerprint(undefined), row);
    expect(subject.entries()).toEqual([row]);
    expect(await subject.read('example')).toEqual(row);
    await expect(subject.replace('example', subject.fingerprint(undefined), undefined)).rejects.toThrow('changed');
    const restarted = new HarnessEntries(state);
    await restarted.hydrate();
    expect(restarted.entries()).toEqual([row]);
    const updated = { ...row, entry: { ...row.entry, version: '2.0.0' } };
    await subject.replace('example', subject.fingerprint(row), updated);
    expect(subject.entries()).toEqual([updated]);
    await subject.replace('example', subject.fingerprint(updated), undefined);
    expect(subject.entries()).toEqual([]);
    // A retained directory snapshot cannot survive a durable revoke it has not yet observed in memory.
    expect(restarted.entries()).toEqual([row]);
    expect(await restarted.read('example')).toBeUndefined();
  } finally {
    await host.stop();
  }
});

test('damaged reads and writes refuse without pretending there are no installed harnesses', async () => {
  const damage = err({ file: 'harness-entries.json', reason: 'io' as const, sentence: 'fixture disk error' });
  const state = { read: async () => damage, update: async () => damage } as unknown as StatePort;
  const subject = new HarnessEntries(state);
  await expect(subject.hydrate()).rejects.toThrow('could not be read');
  await expect(subject.read('example')).rejects.toThrow('could not be read');
  await expect(subject.replace('example', subject.fingerprint(undefined), row)).rejects.toThrow('could not be written');
  expect(subject.entries()).toEqual([]);
});
