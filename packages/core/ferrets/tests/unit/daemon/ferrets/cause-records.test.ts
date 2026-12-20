import { describe, expect, test } from 'bun:test';
import type { CauseActor } from '../../../../contract/causes.ts';
import { DAEMON_ORIGIN, PERSON_ORIGIN, type FerretId, type LaunchOrigin } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * Every start, stop and revive writes its CAUSE first, and a stop the OWNER made sticks: nobody else starts that ferret
 * again, whatever else would allow it. Driven through the real service and the real ledger over an in-memory store.
 */

const STUCK = `you stopped this ferret at ${T0}, so nothing else starts it again: only you can start it again`;
const BOOT = 'boot-1';

function holding(state: 'working' | 'stopped' = 'stopped', options: Parameters<typeof additivesFixture>[0] = {}) {
  const base = additivesFixture({ state, ...options });
  const held = memoryCauses();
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

  test("should write nobody else's stop of an already stopped ferret, so no number of them grows the file", async () => {
    // Arrange
    const f = holding('stopped');

    // Act
    for (let each = 0; each < 50; each += 1)
      await f.service.stop(f.id, 'now', 'again', { kind: 'stopped' }, { kind: 'ferret', id: ferretId('lead') });

    // Assert
    expect(f.held.lines).toEqual([]);
  });

  test('should hold the owner stop before the ferret record is first changed', async () => {
    // Arrange
    const f = holding('working');
    const seen: (string | undefined)[] = [];
    const save = f.ports.save;
    f.ports.save = async record => {
      seen.push(f.held.held?.actor.kind);
      await save(record);
    };

    // Act
    await f.service.stop(f.id, 'now', 'tidying up', { kind: 'stopped' }, { kind: 'owner' });

    // Assert
    expect(seen[0]).toBe('owner');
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

  test("should still refuse after any number of a lead's stops of the already stopped ferret", async () => {
    // Arrange
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });
    for (let each = 0; each < 3_000; each += 1)
      await f.service.stop(f.id, 'now', 'x'.repeat(300), { kind: 'stopped' }, { kind: 'ferret', id: ferretId('lead') });
    f.held.lines.splice(0, f.held.lines.length); // however the log is cut, the hold is its own document

    // Act
    const answer = await f.service.resume(f.id, undefined, asker('ferret'));

    // Assert
    expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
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

  test("should record a conditional stop by the Warden as the Warden's, and write nothing when it is refused", async () => {
    // Arrange
    const f = holding('stopped');
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const launch = (await f.service.handle(f.id)) ?? 'no-handle';
    f.held.lines.length = 0;
    const warden = ferretsPort(f.service, 'warden');

    // Act — refused first (another launch), then made (the launch it was).
    await expect(warden.stop(f.id, 'polite', 'still running', { launch: 'someone-else' })).rejects.toMatchObject({
      status: 409,
    });
    const refused = f.held.lines.length;
    await warden.stop(f.id, 'polite', 'still running', { launch });

    // Assert
    expect(refused).toBe(0);
    expect(f.held.lines).toEqual([
      { at: T0, act: 'stop', actor: { kind: 'warden' }, reason: 'still running', bootId: BOOT },
    ]);
    expect(f.registry.get(f.id)?.state).toBe('stopped');
  });

  const ownerStopped = async () => {
    const f = holding('working');
    await f.service.stop(f.id, 'now', undefined, { kind: 'stopped' }, { kind: 'owner' });
    return f;
  };

  test.each(['relocate', 'board', 'logins'])(
    'should record a resume by the %s plugin as its own, even when it states a person, and so refuse it over the owner stop',
    async consumer => {
      // Arrange
      const f = await ownerStopped();

      // Act
      const answer = await ferretsPort(f.service, consumer).resume(f.id, undefined, { origin: PERSON_ORIGIN });

      // Assert
      expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
      expect(f.runner.starts).toBe(0);
      expect(f.held.held?.actor).toEqual({ kind: 'owner' });
    },
  );

  test("should record a plugin's revive as the plugin when nothing holds, never as the owner", async () => {
    // Arrange
    const f = holding('stopped');

    // Act
    await ferretsPort(f.service, 'relocate').resume(f.id, undefined, { origin: PERSON_ORIGIN });

    // Assert
    expect(f.held.lines.map(line => line.actor)).toEqual([{ kind: 'plugin', id: 'relocate' }]);
  });

  test("should record the Warden's resume as the Warden, whatever origin it states", async () => {
    // Arrange
    const f = await ownerStopped();

    // Act
    const answer = await ferretsPort(f.service, 'warden').resume(f.id, undefined, { origin: PERSON_ORIGIN });

    // Assert
    expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
  });

  test("should take the Mailbox's person send as the owner's revive, which lifts the stop", async () => {
    // Arrange
    const f = await ownerStopped();

    // Act
    const answer = await ferretsPort(f.service, 'mailbox').resume(f.id, undefined, { origin: PERSON_ORIGIN });

    // Assert
    expect(answer.ok).toBe(true);
    expect(f.held.lines.at(-1)).toMatchObject({ act: 'revive', actor: { kind: 'owner' } });
    expect(f.held.held).toBeUndefined();
  });

  test("should never take the Mailbox's QUEUED delivery as the owner's revive: it is refused over the stop", async () => {
    // Arrange
    const f = await ownerStopped();

    // Act
    const answer = await ferretsPort(f.service, 'mailbox').resume(f.id, 'queued words', {
      origin: PERSON_ORIGIN,
      queued: true,
    });

    // Assert
    expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: STUCK } });
    expect(f.runner.starts).toBe(0);
    expect(f.held.held?.actor).toEqual({ kind: 'owner' });
  });

  test("should take the Mailbox's agent send as the plugin's own revive", async () => {
    // Arrange
    const f = holding('stopped');

    // Act
    await ferretsPort(f.service, 'mailbox').resume(f.id, undefined, { origin: { kind: 'agent' } });

    // Assert
    expect(f.held.lines.map(line => line.actor)).toEqual([{ kind: 'plugin', id: 'mailbox' }]);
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
