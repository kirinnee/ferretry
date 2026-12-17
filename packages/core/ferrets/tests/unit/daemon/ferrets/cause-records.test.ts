import { describe, expect, test } from 'bun:test';
import type { CauseActor, CauseRecord } from '../../../../contract/causes.ts';
import { DAEMON_ORIGIN, PERSON_ORIGIN, type FerretId, type LaunchOrigin } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { type CauseStore, createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * Every start, stop and revive writes its CAUSE first, and a stop the OWNER made sticks: nobody else starts that ferret
 * again, whatever else would allow it. Driven through the real service and the real ledger over an in-memory store.
 */

const STUCK = `you stopped this ferret at ${T0}, so nothing else starts it again: only you can start it again`;
const BOOT = 'boot-1';

interface Held {
  readonly lines: CauseRecord[];
  readonly store: CauseStore;
  failAppend: boolean;
  failRead: boolean;
}

function holding(state: 'working' | 'stopped' = 'stopped', options: Parameters<typeof additivesFixture>[0] = {}) {
  const base = additivesFixture({ state, ...options });
  const held: Held = {
    lines: [],
    failAppend: false,
    failRead: false,
    store: {
      append: async (_ferret, record) => {
        if (held.failAppend) throw new Error('disk full');
        held.lines.push(record);
      },
      read: async () => {
        if (held.failRead) throw new Error('unreadable');
        return [...held.lines];
      },
    },
  };
  base.ports.causes = createCauseLedger({ store: held.store, boot: { read: async () => BOOT }, now: () => T0 });
  const service = new FerretsService(base.registry, base.tokens, base.ports);
  return { ...base, service, held };
}

const asker = (kind: CauseActor['kind']): { readonly origin: LaunchOrigin; readonly actor?: 'warden' | 'peer' } => {
  switch (kind) {
    case 'warden':
      return { origin: { kind: 'agent' }, actor: 'warden' };
    case 'ferret':
      return { origin: { kind: 'agent', ferret: ferretId('lead') }, actor: 'peer' };
    case 'daemon':
      return { origin: DAEMON_ORIGIN };
    default:
      return { origin: PERSON_ORIGIN };
  }
};

describe('a stop writes its cause before it acts', () => {
  test('should have the cause on disk when the ferret record is first changed, with who, why and the boot id', async () => {
    // Arrange
    const f = holding('working');
    const seen: number[] = [];
    const save = f.ports.save;
    f.ports.save = async record => {
      seen.push(f.held.lines.length);
      await save(record);
    };

    // Act
    await f.service.stop(f.id, 'now', 'tidying up', { kind: 'stopped' }, { kind: 'owner' });

    // Assert
    expect(seen[0]).toBe(1);
    expect(f.held.lines).toEqual([
      { at: T0, act: 'stop', actor: { kind: 'owner' }, reason: 'tidying up', bootId: BOOT },
    ]);
  });

  test('should still stop the ferret when its cause cannot be written, and say in the journal that none was kept', async () => {
    // Arrange
    const f = holding('working');
    f.held.failAppend = true;

    // Act
    await f.service.stop(f.id, 'now');

    // Assert
    expect(f.registry.get(f.id)?.state).toBe('stopped');
    expect(f.history.map(event => event.type)).toContain('session.cause_unrecorded');
  });

  test('should say the daemon stopped it when its caller named nobody', async () => {
    // Arrange
    const f = holding('working');

    // Act
    await f.service.stop(f.id, 'now');

    // Assert
    expect(f.held.lines[0]?.actor).toEqual({ kind: 'daemon' });
  });

  test('should keep a stop of an already stopped ferret as a cause too', async () => {
    // Arrange
    const f = holding('stopped');

    // Act
    await f.service.stop(f.id, 'now', 'again', { kind: 'stopped' }, { kind: 'owner' });

    // Assert
    expect(f.held.lines.map(line => line.act)).toEqual(['stop']);
  });
});

describe('your stop sticks', () => {
  const others = ['warden', 'ferret', 'daemon'] as const;

  for (const kind of others)
    test(`should refuse a resume by ${kind} over the owner's stop with the sentence, launching and writing nothing`, async () => {
      // Arrange
      const f = holding('working');
      await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });
      const written = f.held.lines.length;

      // Act
      const answer = await f.service.resume(f.id, undefined, asker(kind));

      // Assert
      expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
      expect(f.runner.starts).toBe(0);
      expect(f.registry.get(f.id)?.state).toBe('stopped');
      expect(f.held.lines).toHaveLength(written);
    });

  test('should refuse the lifecycle launch of an owner-stopped ferret with the sentence, before it changes anything', async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });

    // Act
    const refusal = await f.service.heldLaunchRefusal(f.id);
    const answer = await f.service.launchHeld(f.id);

    // Assert
    expect(refusal).toBe(STUCK);
    expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
    expect(f.runner.starts).toBe(0);
  });

  test('should refuse a resume when whether the owner stopped it cannot be read', async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });
    f.held.failRead = true;

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.reason).toContain('could not be read');
    expect(f.runner.starts).toBe(0);
  });

  test('should not let a later stop by anyone else undo it', async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });
    await f.service.stop(f.id, 'now', 'sweeping', { kind: 'stopped' }, { kind: 'warden' });

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(answer.ok).toBe(false);
    expect(f.runner.starts).toBe(0);
  });

  test('should let the owner start it again, and then everyone may, with the revive on record', async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });

    // Act
    const owner = await f.service.resume(f.id, undefined, asker('owner'));
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'warden' });
    const warden = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(owner.ok).toBe(true);
    expect(warden.ok).toBe(true);
    expect(f.held.lines.map(line => `${line.act}:${line.actor.kind}`)).toEqual([
      'stop:owner',
      'revive:owner',
      'stop:warden',
      'revive:warden',
    ]);
  });

  test("should not hold a lead's or the Warden's stop against the Warden's own revive", async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'ferret', id: ferretId('lead') });

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(answer.ok).toBe(true);
  });

  test('should hold a stop made before any cause was kept as the old rules did: no cause, no refusal here', async () => {
    // Arrange
    const f = holding('stopped');

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(answer.ok).toBe(true);
  });
});

describe('a revive writes its cause before it acts', () => {
  test('should have the cause on disk when the ferret record is written, with who and the boot id', async () => {
    // Arrange
    const f = holding('stopped');
    const seen: number[] = [];
    const save = f.ports.save;
    f.ports.save = async record => {
      seen.push(f.held.lines.length);
      await save(record);
    };

    // Act
    await f.service.resume(f.id, undefined, { ...asker('warden'), automatic: true });

    // Assert
    expect(seen[0]).toBe(1);
    expect(f.held.lines).toEqual([
      { at: T0, act: 'revive', actor: { kind: 'warden' }, reason: 'revived automatically', bootId: BOOT },
    ]);
  });

  test('should say resumed for a person and restarted for a replaced live pane', async () => {
    // Arrange
    const person = holding('stopped');
    const replacing = holding('working', { queueing: { held: new Set() } });
    replacing.registry.put({
      ...replacing.registry.get(replacing.id)!,
      handle: replacing.runner.adoptable(replacing.id),
    });

    // Act
    await person.service.resume(person.id, undefined, asker('owner'));
    await replacing.service.resume(replacing.id, undefined, { ...asker('warden'), replaceLiveTerminal: true });

    // Assert
    expect(person.held.lines[0]?.reason).toBe('resumed');
    expect(replacing.held.lines[0]?.reason).toBe('restarted: its live pane was replaced');
  });

  test('should refuse and launch nothing when its cause cannot be written', async () => {
    // Arrange
    const f = holding('stopped');
    f.held.failAppend = true;

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('owner'));

    // Assert
    expect(answer).toEqual({
      ok: false,
      error: { code: 'refused', reason: 'its cause could not be written, so it was not revived' },
    });
    expect(f.runner.starts).toBe(0);
    expect(f.registry.get(f.id)?.state).toBe('stopped');
  });

  test('should write nothing for a ferret that is already running: nothing is relaunched', async () => {
    // Arrange
    const f = holding('working');

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('warden'));

    // Assert
    expect(answer.ok).toBe(true);
    expect(f.held.lines).toEqual([]);
  });
});

describe('a start writes its cause before the ferret exists', () => {
  const starts: readonly [string, Parameters<FerretsService['start']>[0], LaunchOrigin, CauseActor][] = [
    ['the owner', { folder: '/work', by: 'owner' }, PERSON_ORIGIN, { kind: 'owner' }],
    [
      'a lead',
      { folder: '/work', by: 'ferret', parent: ferretId('lead') },
      { kind: 'agent', ferret: ferretId('lead') },
      { kind: 'ferret', id: ferretId('lead') },
    ],
    ['the Warden', { folder: '/work', by: 'warden' }, { kind: 'agent' }, { kind: 'warden' }],
    ['the board', { folder: '/work', by: 'board' }, PERSON_ORIGIN, { kind: 'plugin', id: 'board' }],
  ];

  for (const [who, request, origin, actor] of starts)
    test(`should record ${who} as who started it, ahead of the ferret record`, async () => {
      // Arrange
      const f = holding('stopped', { empty: true });
      f.ports.stateHomeHolding = async () => undefined;
      if (request.parent !== undefined)
        f.registry.put({ ...additivesFixture().registry.get(f.id)!, id: request.parent as FerretId, name: 'lead' });
      const first: number[] = [];
      const save = f.ports.save;
      f.ports.save = async record => {
        if (first.length === 0) first.push(f.held.lines.length);
        await save(record);
      };

      // Act
      const started = await f.service.start(request, origin);

      // Assert
      expect(started.ok).toBe(true);
      expect(first).toEqual([1]);
      expect(f.held.lines[0]).toMatchObject({ act: 'start', actor, reason: `started by ${request.by}`, bootId: BOOT });
    });

  test('should start nothing when its cause cannot be written: no cause is an unwanted start', async () => {
    // Arrange
    const f = holding('stopped', { empty: true });
    f.held.failAppend = true;

    // Act
    const started = f.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);

    // Assert
    await expect(started).rejects.toThrow('its cause could not be written, so it was not started');
    expect(f.runner.starts).toBe(0);
  });
});

describe('through the port other plugins use', () => {
  test.each([
    ['board', { kind: 'plugin', id: 'board' }],
    ['warden', { kind: 'warden' }],
  ] as const)('should record a stop by the %s plugin as its own, never as the owner', async (consumer, actor) => {
    // Arrange
    const f = holding('working');

    // Act
    await ferretsPort(f.service, consumer).stop(f.id, 'now', 'sweeping');

    // Assert
    expect(f.held.lines).toEqual([{ at: T0, act: 'stop', actor, reason: 'sweeping', bootId: BOOT }]);
  });

  test("should not let a plugin's stop stick as the owner's: the Warden may still revive it", async () => {
    // Arrange
    const f = holding('working');
    await ferretsPort(f.service, 'board').stop(f.id, 'now');

    // Act
    const answer = await ferretsPort(f.service, 'warden').resume(f.id, undefined, {
      origin: { kind: 'agent' },
      actor: 'warden',
      automatic: true,
    });

    // Assert
    expect(answer.ok).toBe(true);
  });
});

describe('the latest causes', () => {
  test('should answer the last five lines, oldest first', async () => {
    // Arrange
    const f = holding('working');
    for (let at = 0; at < 7; at += 1)
      await f.service.stop(f.id, 'now', `stop ${at}`, { kind: 'stopped' }, { kind: 'owner' });

    // Act
    const recent = await f.ports.causes!.recent(f.id);

    // Assert
    expect(recent.map(line => line.reason)).toEqual(['stop 2', 'stop 3', 'stop 4', 'stop 5', 'stop 6']);
  });
});
