import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import { PERSON_ORIGIN, type FerretRecord } from '../../../../contract/index.ts';
import {
  FakeHarness,
  FakeRunner,
  emptyChildEnvironment,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A run's money counts only the ferrets Ferretry starts, so a ferret that carries the loop stamp (a member, or a helper of
 * one) is launched with `holdAgents`: its harness takes the tools that start agents of its own away. The lead (no stamp) and
 * every ordinary ferret keep them. Every launch decides it again from the stamp: a start, a resume, Restart CLI.
 */
const run = { task: 'F12', generation: 1, home: 'invented-home' };

function launching(options: { readonly member: boolean; readonly markHome?: string }) {
  const id = ferretId('wren');
  const record: FerretRecord = {
    format: 1,
    id,
    name: 'wren',
    role: 'lead',
    mode: 'auto',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work',
    state: 'stopped',
    createdAt: T0,
    stateAt: T0,
    ...(options.member ? { loopRun: options.markHome === undefined ? run : { ...run, home: options.markHome } } : {}),
  };
  const registry = new FerretRegistry([record]);
  const harness = new FakeHarness();
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => id,
    newName: () => 'wren',
    save: async () => {},
    saveTokens: async () => {},
    harness: () => harness,
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
    after: () => () => {},
    loopStamp: {
      home: 'this-home',
      read: async () => ({ ...(registry.get(id)?.loopRun === undefined ? {} : { run: registry.get(id)?.loopRun }) }),
      write: async (_ferret: unknown, run: unknown) => run as never,
    },
    loopStart: () => ({ admit: async () => ({ allow: true }) as never }),
  };
  const service = new FerretsService(registry, new FerretTokenDirectory(), ports);
  return { id, registry, harness, service };
}

describe('a loop member is launched without the tools that start agents', () => {
  test('a member of a run: held back on a resume and again on Restart CLI', async () => {
    const f = launching({ member: true });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(
      true,
    );
    expect(f.harness.launched.map(spec => spec.holdAgents)).toEqual([true, true]);
  });

  test('the lead and an ordinary ferret keep their agent tools', async () => {
    const f = launching({ member: false });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(f.harness.launched[0]?.holdAgents).toBeUndefined();
  });

  test('a ferret that moved here with the mark of ANOTHER home keeps its agent tools; back in a run of this home it is held back', async () => {
    const f = launching({ member: true, markHome: 'another-home' });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(f.harness.launched[0]?.holdAgents).toBeUndefined();
    const record = f.registry.get(f.id)!;
    f.registry.put({ ...record, loopRun: { ...run, home: 'this-home' } });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(
      true,
    );
    expect(f.harness.launched[1]?.holdAgents).toBe(true);
  });

  test('a ferret taken out of the run gets them back at its next launch', async () => {
    const f = launching({ member: true });
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    const { loopRun: _out, ...taken } = f.registry.get(f.id)!;
    f.registry.put(taken);
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(
      true,
    );
    expect(f.harness.launched.map(spec => spec.holdAgents)).toEqual([true, undefined]);
  });
});
