import { describe, expect, test } from 'bun:test';
import { CAUSE_REASON_MAX, type CauseActor, NO_REASON_GIVEN } from '../../../../contract/causes.ts';
import { AGENT_ORIGIN, DAEMON_ORIGIN, PERSON_ORIGIN, type StartRequest } from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import {
  type BootIdSource,
  UNKNOWN_BOOT_ID,
  createCauseLedger,
  reviveActorOf,
  reviveReason,
  startActorOf,
} from '../../../../daemon/lib/ferrets/causes.ts';

function ledger(boot: BootIdSource = { read: async () => 'boot-1' }) {
  const memory = memoryCauses();
  return { ...memory, memory, ledger: createCauseLedger({ store: memory.store, boot, now: () => T0 }) };
}

describe('writing a cause', () => {
  test('should keep when, what, who, why and the boot id as one line', async () => {
    // Arrange
    const f = ledger();

    // Act
    const written = await f.ledger.write(ferretId('fern'), 'stop', { kind: 'owner' }, '  tidying up  ');

    // Assert
    expect(written).toEqual({ at: T0, act: 'stop', actor: { kind: 'owner' }, reason: 'tidying up', bootId: 'boot-1' });
    expect(f.lines).toEqual([written]);
  });

  test('should say no reason was given for a blank one, and bound a long one', async () => {
    // Arrange
    const f = ledger();

    // Act
    const blank = await f.ledger.write(ferretId('fern'), 'stop', { kind: 'daemon' }, '   ');
    const none = await f.ledger.write(ferretId('fern'), 'stop', { kind: 'daemon' }, undefined);
    const long = await f.ledger.write(ferretId('fern'), 'stop', { kind: 'daemon' }, 'x'.repeat(1_000));

    // Assert
    expect(blank.reason).toBe(NO_REASON_GIVEN);
    expect(none.reason).toBe(NO_REASON_GIVEN);
    expect(long.reason).toHaveLength(CAUSE_REASON_MAX);
  });

  test.each([
    ['cannot say', async () => undefined],
    [
      'fails',
      async () => {
        throw new Error('no sysctl');
      },
    ],
  ])('should record an unknown boot id, never a guess, when the host %s', async (_name, read) => {
    // Arrange
    const f = ledger({ read });

    // Act
    const written = await f.ledger.write(ferretId('fern'), 'start', { kind: 'owner' }, 'go');

    // Assert
    expect(written.bootId).toBe(UNKNOWN_BOOT_ID);
  });

  test('should reject, and keep nothing, when the line cannot be appended', async () => {
    // Arrange
    const memory = memoryCauses();
    memory.failAppend = true;
    const failing = createCauseLedger({ store: memory.store, boot: { read: async () => 'boot-1' }, now: () => T0 });

    // Act / Assert
    await expect(failing.write(ferretId('fern'), 'revive', { kind: 'owner' }, 'x')).rejects.toThrow('disk full');
  });
});

describe('asking whether a stop holds', () => {
  test('should let the owner through without reading anything', async () => {
    // Arrange
    const memory = memoryCauses();
    memory.failRead = true;
    const asked = createCauseLedger({ store: memory.store, boot: { read: async () => 'b' }, now: () => T0 });

    // Act / Assert
    expect(await asked.refusal(ferretId('fern'), { kind: 'owner' })).toBeUndefined();
  });

  test('should refuse everyone else while the owner stop holds, and let them through when it does not', async () => {
    // Arrange
    const f = ledger();

    // Act
    const before = await f.ledger.refusal(ferretId('fern'), { kind: 'warden' });
    await f.ledger.write(ferretId('fern'), 'stop', { kind: 'owner' }, 'enough');
    const during = await f.ledger.refusal(ferretId('fern'), { kind: 'warden' });
    await f.ledger.write(ferretId('fern'), 'revive', { kind: 'owner' }, 'back');
    const after = await f.ledger.refusal(ferretId('fern'), { kind: 'warden' });

    // Assert
    expect(before).toBeUndefined();
    expect(during).toContain('only you can start it again');
    expect(after).toBeUndefined();
  });

  test('should hold the owner stop in its own document, so no number of other lines can push it out', async () => {
    // Arrange
    const f = ledger();
    await f.ledger.write(ferretId('fern'), 'stop', { kind: 'owner' }, 'enough');

    // Act
    for (let each = 0; each < 5_000; each += 1)
      await f.ledger.write(ferretId('fern'), 'stop', { kind: 'ferret', id: ferretId('lead') }, 'x'.repeat(300));
    f.lines.splice(0, f.lines.length); // the log is cut, as a bounded one is

    // Assert
    expect(f.memory.held?.actor).toEqual({ kind: 'owner' });
    expect(await f.ledger.refusal(ferretId('fern'), { kind: 'ferret', id: ferretId('lead') })).toContain(
      'only you can start it again',
    );
  });

  test('should keep the hold before the line, and let it go only after the owner start is on disk', async () => {
    // Arrange
    const f = ledger();

    // Act / Assert: a stop whose line cannot be appended still holds
    f.memory.failAppend = true;
    await expect(f.ledger.write(ferretId('fern'), 'stop', { kind: 'owner' }, 'enough')).rejects.toThrow('disk full');
    expect(f.memory.held?.act).toBe('stop');
    // an owner revive whose line cannot be appended does not lift it
    await expect(f.ledger.write(ferretId('fern'), 'revive', { kind: 'owner' }, 'back')).rejects.toThrow('disk full');
    expect(f.memory.held?.act).toBe('stop');
    // one that is written lifts it
    f.memory.failAppend = false;
    await f.ledger.write(ferretId('fern'), 'revive', { kind: 'owner' }, 'back');
    expect(f.memory.held).toBeUndefined();
  });

  test('should refuse when the history cannot be read: a doubt fails closed', async () => {
    // Arrange
    const memory = memoryCauses();
    memory.failRead = true;
    const unreadable = createCauseLedger({ store: memory.store, boot: { read: async () => 'b' }, now: () => T0 });

    // Act
    const refusal = await unreadable.refusal(ferretId('fern'), { kind: 'daemon' });

    // Assert
    expect(refusal).toBe('whether you stopped fern could not be read, so nothing started it again');
  });
});

describe('who a start or a revive is by', () => {
  const lead = ferretId('lead');
  const request = (by: StartRequest['by'], parent = undefined as StartRequest['parent']): StartRequest => ({
    folder: '/work',
    by,
    ...(parent === undefined ? {} : { parent }),
  });

  test.each<[StartRequest, CauseActor]>([
    [request('owner'), { kind: 'owner' }],
    [request('ferret', lead), { kind: 'ferret', id: lead }],
    [request('ferret'), { kind: 'plugin', id: 'ferret' }],
    [request('warden'), { kind: 'warden' }],
    [request('pack'), { kind: 'plugin', id: 'pack' }],
    [request('board'), { kind: 'plugin', id: 'board' }],
    [request('loop'), { kind: 'plugin', id: 'loop' }],
  ])('should read a start %j as %j', (asked, actor) => {
    // Arrange / Act / Assert
    expect(startActorOf(asked)).toEqual(actor);
  });

  test.each<[Parameters<typeof reviveActorOf>[0], CauseActor]>([
    [{ origin: PERSON_ORIGIN }, { kind: 'owner' }],
    [{ origin: PERSON_ORIGIN, actor: 'admin-cli' as const }, { kind: 'owner' }],
    [{ origin: AGENT_ORIGIN, actor: 'warden' as const }, { kind: 'warden' }],
    [{ origin: PERSON_ORIGIN, actor: 'warden' as const }, { kind: 'warden' }],
    [
      { origin: { kind: 'agent', ferret: lead } as const, actor: 'peer' as const },
      { kind: 'ferret', id: lead },
    ],
    [{ origin: AGENT_ORIGIN, actor: 'peer' as const }, { kind: 'daemon' }],
    [{ origin: DAEMON_ORIGIN, actor: 'daemon' as const }, { kind: 'daemon' }],
    [
      { origin: PERSON_ORIGIN, causeActor: { kind: 'plugin', id: 'relocate' } as const },
      { kind: 'plugin', id: 'relocate' },
    ],
    [{ origin: AGENT_ORIGIN, actor: 'warden' as const, causeActor: { kind: 'owner' } as const }, { kind: 'owner' }],
  ])('should read a revive %j as %j, from the admitted origin and never a request value', (options, actor) => {
    // Arrange / Act / Assert
    expect(reviveActorOf(options)).toEqual(actor);
  });
});

describe('beginning and stopping through the ledger', () => {
  const failing = () => {
    const memory = memoryCauses();
    memory.failAppend = true;
    return createCauseLedger({ store: memory.store, boot: { read: async () => 'b' }, now: () => T0 });
  };

  test('should say a start or revive was not written, in words, and a stop that it was not kept', async () => {
    // Arrange
    const ledger = failing();

    // Act / Assert
    expect(await ledger.begin(ferretId('fern'), 'start', { kind: 'owner' }, 'go')).toBe(
      'its cause could not be written, so it was not started',
    );
    expect(await ledger.begin(ferretId('fern'), 'revive', { kind: 'owner' }, 'go')).toBe(
      'its cause could not be written, so it was not revived',
    );
    expect(await ledger.stopped(ferretId('fern'), { kind: 'owner' }, 'enough', false)).toBe(false);
  });

  test('should answer nothing wrong and keep the line when it is written', async () => {
    // Arrange
    const f = ledger();

    // Act / Assert
    expect(await f.ledger.begin(ferretId('fern'), 'start', { kind: 'owner' }, 'go')).toBeUndefined();
    expect(await f.ledger.stopped(ferretId('fern'), { kind: 'owner' }, 'enough', false)).toBe(true);
    expect(f.lines.map(line => line.act)).toEqual(['start', 'stop']);
  });

  test("should write nothing for a non-owner stop of an already stopped ferret, and the owner's own still", async () => {
    // Arrange
    const f = ledger();

    // Act
    const lead = await f.ledger.stopped(ferretId('fern'), { kind: 'ferret', id: ferretId('lead') }, 'again', true);
    const owner = await f.ledger.stopped(ferretId('fern'), { kind: 'owner' }, 'mine', true);

    // Assert
    expect([lead, owner]).toEqual([true, true]);
    expect(f.lines.map(line => line.actor.kind)).toEqual(['owner']);
  });

  test.each([
    [{ automatic: true }, false, 'revived automatically'],
    [{}, false, 'resumed'],
    [{ automatic: true }, true, 'restarted: its live pane was replaced'],
  ])('should word the reason of a revive %j (replacing %j) as %p', (options, replacing, words) => {
    // Arrange / Act / Assert
    expect(reviveReason(options, replacing)).toBe(words);
  });
});

describe('what another plugin may read of a ferret’s causes', () => {
  const fern = ferretId('fern');

  test('should answer the structured facts of a clean read, without the free text, and empty when none were written', async () => {
    // Arrange
    const f = ledger();
    expect(await f.ledger.inspect(fern)).toEqual({ kind: 'read', causes: [] });
    await f.ledger.write(fern, 'start', { kind: 'owner' }, 'my own words, never shown to a reader');
    await f.ledger.write(fern, 'stop', { kind: 'plugin', id: 'loops' }, 'secret-ish text');

    // Act
    const read = await f.ledger.inspect(fern);

    // Assert
    expect(read).toEqual({
      kind: 'read',
      causes: [
        { at: T0, act: 'start', actor: { kind: 'owner' }, bootId: 'boot-1' },
        { at: T0, act: 'stop', actor: { kind: 'plugin', id: 'loops' }, bootId: 'boot-1' },
      ],
    });
    expect(JSON.stringify(read)).not.toContain('words');
    expect(JSON.stringify(read)).not.toContain('secret-ish');
  });

  test('should say damaged, with how many lines did not check, rather than a clean read', async () => {
    // Arrange
    const f = ledger();
    await f.ledger.write(fern, 'start', { kind: 'owner' }, 'x');
    f.memory.unreadable = 2;

    // Act / Assert
    expect(await f.ledger.inspect(fern)).toEqual({
      kind: 'damaged',
      causes: [{ at: T0, act: 'start', actor: { kind: 'owner' }, bootId: 'boot-1' }],
      unreadable: 2,
    });
  });

  test('should say absent when the ferret has no cause file, and unavailable when it cannot be read', async () => {
    // Arrange
    const f = ledger();
    f.memory.absent = true;
    expect(await f.ledger.inspect(fern)).toEqual({ kind: 'absent' });
    f.memory.absent = false;
    f.memory.failRead = true;

    // Act / Assert
    expect(await f.ledger.inspect(fern)).toEqual({ kind: 'unavailable' });
  });
});

describe('the boot id now', () => {
  test('should answer the one the lines are written with, and undefined when the host cannot say or the read fails', async () => {
    // Arrange / Act / Assert
    expect(await ledger({ read: async () => 'boot-9' }).ledger.bootId()).toBe('boot-9');
    expect(await ledger({ read: async () => undefined }).ledger.bootId()).toBeUndefined();
    expect(
      await ledger({
        read: async () => {
          throw new Error('no /proc');
        },
      }).ledger.bootId(),
    ).toBeUndefined();
  });
});
