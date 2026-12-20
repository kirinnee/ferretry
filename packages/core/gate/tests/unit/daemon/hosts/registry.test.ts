import { describe, expect, test } from 'bun:test';
import { HOSTS_MAX } from '../../../../contract/index.ts';
import { fakeWatch, keyN, plain, world } from './support.ts';

describe('pairing a host', () => {
  test('a paired host is listed without its key, and the log says the HOST paired, never this computer', async () => {
    // Arrange
    const subject = world();

    // Act
    const actual = await subject.registry.enroll({ name: 'build box', key: keyN(1) });
    const listed = await subject.registry.list();

    // Assert
    expect(plain(actual)).toEqual({
      ok: true,
      host: { id: 'host-1', name: 'build box', pairedAt: '2026-12-19T08:00:00.000Z', local: false },
    });
    expect(plain(listed)).toEqual([
      { id: 'host-1', name: 'build box', pairedAt: '2026-12-19T08:00:00.000Z', local: false },
    ]);
    expect(subject.saved()[0]?.key).toBe(keyN(1));
    expect(subject.audit).toEqual([
      {
        event: 'host.paired',
        actor: { kind: 'linked-host', deviceId: 'host-1', deviceName: 'build box' },
        subject: 'build box',
        outcome: 'succeeded',
        detail: { local: false },
      },
    ]);
  });

  test.each([
    ['a name that reads as this computer', 'This Computer', keyN(1), 'reserved-name'],
    ['a name that reads as a linked host', ' a  linked HOST ', keyN(1), 'reserved-name'],
  ])('refuses %s', async (_label, name, key, refusal) => {
    // Arrange
    const subject = world();

    // Act
    const actual = await subject.registry.enroll({ name, key });

    // Assert
    expect(actual).toEqual({ ok: false, refusal } as never);
    expect(subject.saved()).toEqual([]);
  });

  test('one key is never two hosts', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'a', key: keyN(1) });

    // Act
    const actual = await subject.registry.enroll({ name: 'b', key: keyN(1) });

    // Assert
    expect(actual).toEqual({ ok: false, refusal: 'key-in-use' });
    expect(subject.saved()).toHaveLength(1);
  });

  test('past the most hosts a machine keeps, the next pairing is refused until one is revoked', async () => {
    // Arrange
    const subject = world();
    for (let n = 1; n <= HOSTS_MAX; n += 1) await subject.registry.enroll({ name: `h${String(n)}`, key: keyN(n) });

    // Act
    const refused = await subject.registry.enroll({ name: 'one more', key: keyN(99) });
    await subject.registry.revoke('host-1', { kind: 'host' });
    const accepted = await subject.registry.enroll({ name: 'one more', key: keyN(99) });

    // Assert
    expect(refused).toEqual({ ok: false, refusal: 'too-many' });
    expect(accepted.ok).toBe(true);
  });

  test('a host that could not be saved is not paired and is not in the log', async () => {
    // Arrange
    const subject = world();
    subject.failWrites = true;

    // Act
    const actual = await subject.registry.enroll({ name: 'a', key: keyN(1) });

    // Assert
    expect(actual).toEqual({ ok: false, refusal: 'not-saved' });
    expect(await subject.registry.list()).toEqual([]);
    expect(subject.audit).toEqual([]);
  });

  test('two pairings at once cannot both pass the bound or the key check', async () => {
    // Arrange
    const subject = world();

    // Act
    const both = await Promise.all([
      subject.registry.enroll({ name: 'a', key: keyN(1) }),
      subject.registry.enroll({ name: 'b', key: keyN(1) }),
    ]);

    // Assert
    expect(both.map(outcome => outcome.ok)).toEqual([true, false]);
  });

  test('a failing audit log does not undo a pairing', async () => {
    // Arrange
    const subject = world();
    subject.failAudit = true;

    // Act
    const actual = await subject.registry.enroll({ name: 'a', key: keyN(1) });

    // Assert
    expect(actual.ok).toBe(true);
    expect(await subject.registry.list()).toHaveLength(1);
  });

  test('an unreadable store is an error to the caller, then retried on the next ask', async () => {
    // Arrange
    const subject = world();
    subject.failReads = true;

    // Act + Assert
    await expect(subject.registry.list()).rejects.toThrow('unreadable');
    expect(await subject.registry.holderFor('host-1')).toBeUndefined();
    subject.failReads = false;
    expect(await subject.registry.list()).toEqual([]);
  });
});

describe('hosts paired before this start', () => {
  test('are read from the store and can link and be revoked', async () => {
    // Arrange
    const subject = world([
      { id: 'host-old', name: 'old box', key: keyN(1), pairedAt: '2026-12-01T00:00:00.000Z' as never, local: false },
    ]);

    // Act
    const holder = await subject.registry.holderFor('host-old');
    const revoked = await subject.registry.revoke('host-old', { kind: 'host' });

    // Assert
    expect(holder?.key).toBe(keyN(1));
    expect(revoked).toBe('revoked');
    expect(subject.saved()).toEqual([]);
  });
});

describe('the host on this machine', () => {
  const by = { kind: 'host' } as const;

  test('is paired as local, with this computer as the actor', async () => {
    // Arrange
    const subject = world();

    // Act
    const actual = await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);

    // Assert
    expect(actual.ok && actual.host.local).toBe(true);
    expect(subject.audit[0]?.actor).toEqual({ kind: 'host' });
  });

  test('the same key again answers the host already paired and writes nothing new', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);

    // Act
    const again = await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);

    // Assert
    expect(again.ok && again.host.id).toBe('host-1');
    expect(subject.audit).toHaveLength(1);
  });

  test('a key another host already holds is refused WITHOUT revoking the old local host', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);
    await subject.registry.enroll({ name: 'remote', key: keyN(2) });

    // Act
    const actual = await subject.registry.enrollLocal({ name: 'this machine', key: keyN(2) }, by);

    // Assert
    expect(actual).toEqual({ ok: false, refusal: 'key-in-use' });
    expect(await subject.registry.holderFor('host-1')).toBeDefined();
  });

  test('another key replaces it, and the old host is revoked', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);

    // Act
    const replaced = await subject.registry.enrollLocal({ name: 'this machine', key: keyN(2) }, by);

    // Assert
    expect(replaced.ok && replaced.host.id).toBe('host-2');
    expect(await subject.registry.holderFor('host-1')).toBeUndefined();
    expect(subject.audit.map(row => row.event)).toEqual(['host.paired', 'host.revoked', 'host.paired']);
  });
  test('two local enrolments at once leave ONE local host: the second replaces the first, never races it', async () => {
    // Arrange
    const subject = world();

    // Act
    const [first, second] = await Promise.all([
      subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by),
      subject.registry.enrollLocal({ name: 'this machine', key: keyN(2) }, by),
    ]);

    // Assert
    expect(first.ok && second.ok).toBe(true);
    expect(subject.saved().filter(host => host.local)).toHaveLength(1);
    expect(subject.saved().map(host => host.key)).toEqual([keyN(2)]);
    expect(subject.audit.map(row => row.event)).toEqual(['host.paired', 'host.revoked', 'host.paired']);
  });

  test('two local enrolments of the SAME key at once pair it once', async () => {
    // Arrange
    const subject = world();

    // Act
    const [first, second] = await Promise.all([
      subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by),
      subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by),
    ]);

    // Assert
    expect(first.ok && second.ok && first.host.id === second.host.id).toBe(true);
    expect(subject.saved()).toHaveLength(1);
    expect(subject.audit).toHaveLength(1);
  });

  test('a reserved name is refused BEFORE the old local host is revoked', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enrollLocal({ name: 'this machine', key: keyN(1) }, by);

    // Act
    const actual = await subject.registry.enrollLocal({ name: 'This Computer', key: keyN(2) }, by);

    // Assert
    expect(actual).toEqual({ ok: false, refusal: 'reserved-name' });
    expect(await subject.registry.holderFor('host-1')).toBeDefined();
  });
});

describe('revoking a host', () => {
  test('ends every link it has open at once, removes it, and says so in the log', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const first = fakeWatch('s1');
    const second = fakeWatch('s2');
    const other = fakeWatch('s3');
    subject.registry.watch('host-1', first);
    subject.registry.watch('host-1', second);
    await subject.registry.enroll({ name: 'other', key: keyN(2) });
    subject.registry.watch('host-2', other);

    // Act
    const actual = await subject.registry.revoke('host-1', { kind: 'device', deviceId: 'phone' });

    // Assert
    expect(actual).toBe('revoked');
    expect([first.calls, second.calls, other.calls]).toEqual([['revoked'], ['revoked'], []]);
    expect(await subject.registry.holderFor('host-1')).toBeUndefined();
    expect(subject.audit.at(-1)).toEqual({
      event: 'host.revoked',
      actor: { kind: 'device', deviceId: 'phone' },
      subject: 'box',
      outcome: 'succeeded',
      detail: { host: 'host-1' },
    });
  });

  test('an unknown host is answered unknown and records nothing', async () => {
    // Arrange
    const subject = world();

    // Act
    const actual = await subject.registry.revoke('host-9', { kind: 'host' });

    // Assert
    expect(actual).toBe('unknown');
    expect(subject.audit).toEqual([]);
  });

  test('a revoke that could not be saved says so and ends nothing', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const watch = fakeWatch('s1');
    subject.registry.watch('host-1', watch);
    subject.failWrites = true;

    // Act + Assert
    await expect(subject.registry.revoke('host-1', { kind: 'host' })).rejects.toThrow('disk full');
    expect(watch.calls).toEqual([]);
    expect(await subject.registry.holderFor('host-1')).toBeDefined();
  });
});

describe('a link of a host', () => {
  test('is watched only while the host is paired, and the release forgets it', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });

    // Act
    const unknown = subject.registry.watch('host-9', fakeWatch('s0'));
    const release = subject.registry.watch('host-1', fakeWatch('s1'));
    const before = subject.registry.forwardName('s1');
    release?.();

    // Assert
    expect(unknown).toBeUndefined();
    expect(before).toStartWith('host-1.');
    expect(subject.registry.forwardName('s1')).toBeUndefined();
    expect(subject.registry.forwardName('never')).toBeUndefined();
  });

  test('a reconnect of the same host gets a different forward name, so an old answer cannot reach it', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    subject.registry.watch('host-1', fakeWatch('s1'));
    const old = subject.registry.forwardName('s1');
    subject.registry.watch('host-1', fakeWatch('s2'));

    // Act
    const reconnected = subject.registry.forwardName('s2');
    subject.clockMs += 1;
    subject.registry.watch('host-1', fakeWatch('s3'));

    // Assert
    expect(reconnected).not.toBe(old);
    expect(subject.registry.forwardName('s3')).not.toBe(reconnected);
    expect(old).not.toContain('/');
  });

  test('is recorded when admitted, with the time of the last link kept', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    subject.clockMs += 5_000;

    // Act
    await subject.registry.linked('host-1');
    await subject.registry.linked('host-9');

    // Assert
    expect(String((await subject.registry.list())[0]?.lastLinkedAt)).toBe('2026-12-19T08:00:05.000Z');
    expect(subject.audit.at(-1)).toEqual({
      event: 'host.linked',
      actor: { kind: 'linked-host', deviceId: 'host-1', deviceName: 'box' },
      subject: 'box',
      outcome: 'succeeded',
    });
    expect(subject.audit.filter(row => row.event === 'host.linked')).toHaveLength(1);
  });

  test('is still recorded when the last-linked time cannot be saved', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    subject.failWrites = true;

    // Act
    await subject.registry.linked('host-1');

    // Assert
    expect((await subject.registry.list())[0]?.lastLinkedAt).toBeUndefined();
    expect(subject.audit.at(-1)?.event).toBe('host.linked');
  });

  test('a refused hello is not recorded when the hosts cannot be read, and says nothing more', async () => {
    // Arrange
    const subject = world();
    subject.failReads = true;

    // Act
    await subject.registry.refused('host-1', 'unknown-host');

    // Assert
    expect(subject.audit).toEqual([]);
  });

  test('a refused hello is recorded against the host, and one for no host is not', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });

    // Act
    await subject.registry.refused('host-1', 'host-build-mismatch');
    await subject.registry.refused('host-9', 'unknown-host');

    // Assert
    expect(subject.audit.slice(1)).toEqual([
      {
        event: 'host.linked',
        actor: { kind: 'linked-host', deviceId: 'host-1', deviceName: 'box' },
        subject: 'box',
        outcome: 'refused',
        detail: { reason: 'host-build-mismatch' },
      },
    ]);
  });
});

describe('telling who kept a host id that it was revoked', () => {
  test('a revoke says so once, after the record is gone and the log has it', async () => {
    const subject = world();
    await subject.registry.enroll({ name: 'build box', key: keyN(1) });
    await subject.registry.enroll({ name: 'other box', key: keyN(2) });
    expect(subject.revoked).toEqual([]);
    expect(await subject.registry.revoke('host-1', { kind: 'host' })).toBe('revoked');
    expect(subject.revoked).toEqual(['host-1']);
    expect(subject.saved().map(host => host.id)).toEqual(['host-2']);
    expect(subject.audit.some(row => row.event === 'host.revoked')).toBe(true);
  });

  test('a host that is not paired says nothing', async () => {
    const subject = world();
    expect(await subject.registry.revoke('host-9', { kind: 'host' })).toBe('unknown');
    expect(subject.revoked).toEqual([]);
  });

  test('a new local host replaces the old one and the old one is told as revoked', async () => {
    const subject = world();
    await subject.registry.enrollLocal({ name: 'here', key: keyN(1) }, { kind: 'host' });
    await subject.registry.enrollLocal({ name: 'here', key: keyN(2) }, { kind: 'host' });
    expect(subject.revoked).toEqual(['host-1']);
  });
});
