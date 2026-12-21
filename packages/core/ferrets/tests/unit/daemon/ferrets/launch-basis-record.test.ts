import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { describe, expect, test } from 'bun:test';
import type { InstructionEntry } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import type { FerretId, FerretRecord } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import type { LaunchBasis } from '../../../../daemon/lib/ferrets/launch-basis.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * R-0128 what a launch records of what the CLI ran on (the harness version, the runtime, the login, the model): a record that
 * could not be written leaves NO record, never the previous launch's, so a resumed ferret is never compared against what an
 * earlier launch ran on. The words of Ferretry's own instructions are not part of it.
 */

const BOARD: InstructionEntry = {
  plugin: 'board' as never,
  id: 'board',
  text: 'the board rules',
  when: { role: 'any' },
};

const settle = async (): Promise<void> => {
  for (let at = 0; at < 8; at += 1) await Promise.resolve();
};

function fixture(
  records: readonly FerretRecord[],
  failWrite: () => boolean,
  probe: () => Promise<string | undefined> = async () => '3.1.4',
  failForget: () => boolean = () => false,
) {
  const kept = new Map<FerretId, LaunchBasis>();
  const forgotten: FerretId[] = [];
  const asked: boolean[] = [];
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => ferretId('f1'),
    newName: () => 'fern1',
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === 'claude-code' ? new FakeHarness('claude-code') : undefined),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [BOARD],
    folder: path => ok(fenced(path)),
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
    harnessVersion: async (_key, options) => {
      asked.push(options?.fresh === true);
      return await probe();
    },
    launchBasis: {
      write: async (ferret, basis) => {
        if (failWrite()) throw new Error('disk full');
        kept.set(ferret, basis);
      },
      forget: async ferret => {
        if (failForget()) throw new Error('disk gone');
        forgotten.push(ferret);
        kept.delete(ferret);
      },
    },
  };
  return {
    kept,
    asked,
    forgotten,
    service: new FerretsService(new FerretRegistry(records), new FerretTokenDirectory(), ports),
  };
}

const stopped: FerretRecord = {
  format: 1,
  id: ferretId('old'),
  name: 'old',
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'stopped',
  harnessConversation: 'conv-1',
  createdAt: T0,
  stateAt: T0,
};

describe('R-0128 the launch record of what a ferret ran on', () => {
  test('R-0128 a launch whose write lands records the harness version it ran on, and forgets nothing', async () => {
    const f = fixture([stopped], () => false);
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    await settle();
    expect([...f.kept.keys()]).toEqual([ferretId('old')]);
    expect(f.kept.get(ferretId('old'))).toEqual({ harnessVersion: '3.1.4' });
    // The launch reads the version FRESH (an auto-update inside the daemon's held minute must not record the old one).
    expect(f.asked).toEqual([true]);
    // Not a word of the instructions the launch told is kept.
    expect(JSON.stringify([...f.kept.values()])).not.toContain('board');
    expect(f.forgotten).toEqual([]);
  });

  test("R-0128 a launch whose write fails leaves no record: the previous launch's is forgotten, never compared against", async () => {
    const f = fixture([stopped], () => true);
    // What an EARLIER launch ran this ferret on, still on disk.
    f.kept.set(ferretId('old'), { harnessVersion: '0.0.1' });
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    // The launch itself still succeeds: the record is advice.
    if (!resumed.ok) throw new Error(resumed.error.reason);
    expect(f.forgotten).toEqual([ferretId('old')]);
    expect(f.kept.has(ferretId('old'))).toBe(false);
  });

  test('R-0128 a version write that fails after the launch record landed forgets that record; one that cannot be forgotten either fails nothing', async () => {
    for (const failForget of [false, true]) {
      let writes = 0;
      const f = fixture(
        [stopped],
        // The launch record lands; the later write that adds the version is the one that fails.
        () => {
          writes += 1;
          return writes > 1;
        },
        async () => '3.1.4',
        () => failForget,
      );
      const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
      if (!resumed.ok) throw new Error(resumed.error.reason);
      await settle();
      expect(f.forgotten).toEqual(failForget ? [] : [ferretId('old')]);
      expect(f.kept.has(ferretId('old'))).toBe(failForget);
    }
  });

  test('R-0128 a launch does NOT wait for a slow harness probe: the record is there at once and gets the version when the read resolves', async () => {
    let release: (version: string) => void = () => undefined;
    const slow = new Promise<string>(go => {
      release = go;
    });
    const f = fixture(
      [stopped],
      () => false,
      async () => await slow,
    );
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    // The launch is over while the probe is still out; the record exists without a version.
    expect(f.kept.get(ferretId('old'))).toEqual({});
    release('4.0.0');
    await settle();
    expect(f.kept.get(ferretId('old'))).toEqual({ harnessVersion: '4.0.0' });
  });

  test('R-0128 a probe that fails adds no version: the record stays version-less, so nothing is compared on it', async () => {
    const f = fixture(
      [stopped],
      () => false,
      async () => {
        throw new Error('timeout');
      },
    );
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    await settle();
    expect(f.kept.get(ferretId('old'))).toEqual({});
    expect(f.forgotten).toEqual([]);
  });
});
