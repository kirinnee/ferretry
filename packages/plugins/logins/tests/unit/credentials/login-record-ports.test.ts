/**
 * The record port of the status service: a free read is kept and a restart (a new service over the same record) lists it with no
 * read; a record that cannot be read or written changes nothing else; a removed or signed-in-again login loses its number. Fake
 * tokens, no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { StoredCredentialResolution } from '../../../daemon/lib/credentials/credentials.ts';
import {
  type CredentialRecordStore,
  CredentialStatusService,
  type CredentialStatusPorts,
  InMemoryCredentialStatusStore,
  localCredentialFacts,
  type RecordedReading,
} from '../../../daemon/lib/credentials/credential-status.ts';

const NOW = 1_786_000_000_000;
const HOUR = 3_600_000;
const RESOLUTION: StoredCredentialResolution = {
  harness: 'claude',
  store: 'ferretry',
  secureStorage: '/fy/fleet/credentials/work',
  storageDirectory: '/fy/fleet/credentials/work',
  credentialFile: '/fy/fleet/credentials/work/.credentials.json',
  ownedDirectory: '/fy/fleet/credentials/work',
};
const CODEX_RESOLUTION: StoredCredentialResolution = {
  harness: 'codex',
  store: 'ferretry',
  canonicalFile: '/fy/fleet/credentials/cx/auth.json',
  ownedDirectory: '/fy/fleet/credentials/cx',
};
const BLOB = JSON.stringify({
  claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: NOW + 48 * HOUR },
});

const memoryRecord = (
  options: { readonly failRead?: boolean; readonly failWrite?: boolean; readonly failForget?: boolean } = {},
) => {
  const held = new Map<string, RecordedReading>();
  const store: CredentialRecordStore = {
    read: async id => {
      if (options.failRead === true) throw new Error('unreadable');
      return held.get(id);
    },
    write: async (id, reading) => {
      if (options.failWrite === true) throw new Error('refused');
      held.set(id, reading);
    },
    forget: async id => {
      if (options.failForget === true) throw new Error('refused');
      held.delete(id);
    },
  };
  return { held, store };
};

const service = (record: CredentialRecordStore | undefined, heads = new InMemoryCredentialStatusStore()) => {
  const ports: CredentialStatusPorts = {
    local: async stored => localCredentialFacts(stored.harness, { outcome: 'found', blob: BLOB }, 'fp'),
    passiveUsage: async () => undefined,
    activeUsage: async resolution => ({
      result: {
        usageBased: true,
        ok: true,
        shortWindow: { usedPercent: 96, resetAt: NOW + HOUR },
        longWindow: { usedPercent: 41 },
      },
      local: localCredentialFacts(resolution.harness, { outcome: 'found', blob: BLOB }, 'fp'),
    }),
    refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
    heads,
    ...(record === undefined ? {} : { record }),
    now: () => NOW,
    usageIntervalMs: 60_000,
  };
  return new CredentialStatusService(ports);
};

const SUBJECT = { id: 'work', resolution: RESOLUTION };

describe('the last free read, kept', () => {
  it('writes the read to the record, and a new service over the same record lists it with no read', async () => {
    const record = memoryRecord();
    const read = await service(record.store).readForMove(SUBJECT);
    should(read.usage.fiveHour.usedPercent).equal(96);
    should(record.held.get('work')).deepEqual({
      readAt: NOW,
      readBy: 'anthropic-usage',
      fiveHour: { usedPercent: 96, resetAt: NOW + HOUR },
      weekly: { usedPercent: 41 },
    });

    const after = (await service(record.store).healthRead(SUBJECT)).view;
    should(after.usage).deepEqual({
      fiveHour: { usedPercent: 96, resetAt: NOW + HOUR },
      weekly: { usedPercent: 41 },
      source: 'anthropic-usage',
      at: NOW,
    });
  });

  it('keeps a Codex read under its own word', async () => {
    const record = memoryRecord();
    await service(record.store).readForMove({ id: 'cx', resolution: CODEX_RESOLUTION });
    should(record.held.get('cx')?.readBy).equal('codex-usage');
  });

  it('says nothing more than before when the record cannot be written or read, and when there is none', async () => {
    for (const record of [memoryRecord({ failWrite: true }).store, undefined]) {
      should((await service(record).readForMove(SUBJECT)).usage.fiveHour.usedPercent).equal(96);
    }
    const unreadable = memoryRecord({ failRead: true });
    should((await service(unreadable.store).healthRead(SUBJECT)).view.usage).deepEqual({ fiveHour: {}, weekly: {} });
  });
});

describe('a number goes with its login', () => {
  it('forgets the record and the read held in memory, so no other account shows the old percent', async () => {
    const record = memoryRecord();
    const heads = new InMemoryCredentialStatusStore();
    const status = service(record.store, heads);
    await status.readForMove(SUBJECT);
    should((await heads.read('work'))?.activeUsage).not.equal(undefined);

    await status.forgetRecord('work');
    should(record.held.has('work')).equal(false);
    should((await heads.read('work'))?.activeUsage).equal(undefined);
    should((await status.healthRead(SUBJECT)).view.usage).deepEqual({ fiveHour: {}, weekly: {} });
  });

  it('never rejects: a record that refuses, a head that cannot be read, and a login with no number', async () => {
    await service(memoryRecord({ failForget: true }).store).forgetRecord('work');
    await service(undefined).forgetRecord('never-read');
    const heads = new InMemoryCredentialStatusStore();
    const status = service(memoryRecord().store, heads);
    await status.readForMove(SUBJECT);
    heads.write = async () => {
      throw new Error('refused');
    };
    await status.forgetRecord('work');
  });
});

describe('a read that began before the number was forgotten', () => {
  it('does not keep what it found: it may be of the account before', async () => {
    const record = memoryRecord();
    const heads = new InMemoryCredentialStatusStore();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const ports: CredentialStatusPorts = {
      local: async stored => localCredentialFacts(stored.harness, { outcome: 'found', blob: BLOB }, 'fp'),
      passiveUsage: async () => undefined,
      activeUsage: async resolution => {
        await gate;
        return {
          result: { usageBased: true, ok: true, shortWindow: { usedPercent: 96, resetAt: NOW + HOUR } },
          local: localCredentialFacts(resolution.harness, { outcome: 'found', blob: BLOB }, 'fp'),
        };
      },
      refresh: { refresh: async () => ({ outcome: 'unavailable', reason: 'no' }) },
      heads,
      record: record.store,
      now: () => NOW,
      usageIntervalMs: 60_000,
    };
    const status = new CredentialStatusService(ports);
    const reading = status.readForMove(SUBJECT);
    await status.forgetRecord('work');
    release();
    should((await reading).usage).deepEqual({ fiveHour: {}, weekly: {} });
    should(record.held.has('work')).equal(false);
    should((await heads.read('work'))?.activeUsage).equal(undefined);
  });
});
