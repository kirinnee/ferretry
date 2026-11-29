import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { forkInherit, pointedTurns } from '../../../../daemon/features/forks.feature.ts';
import { started, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * What a fork keeps of its source's session folder, over REAL ferret folders (the deliver fixture's): the person's first
 * message travels as `turns/turn-001.md` and the conversation names it by path, so the chat can show the person's words in
 * the fork only when the fork's own folder holds the same document under the same number. Only what the fork's retained
 * conversation points at is copied, and a number the fork already wrote is never replaced.
 */

const logged = () => {
  const lines: string[] = [];
  return { lines, log: { warn: (message: string) => void lines.push(message) } };
};

/** A retained conversation whose person messages point at these turns of `source`, as a delivered message reads. */
const retaining = (w: World, source: string, turns: readonly number[]) => async () =>
  new TextEncoder().encode(
    turns
      .map(turn => `{"type":"user","message":"Read the file ${turnFile(w, source, turn)} now and follow it."}`)
      .join('\n'),
  );

const absent = async (path: string) => await expect(readFile(path, 'utf8')).rejects.toThrow();

describe('a fork takes the turn documents of its source', () => {
  test('should hold the source turn-001 under the same number, with the source untouched', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'say hello to the sweep');
    const fork = await started(w);
    const { log, lines } = logged();
    const before = await readFile(turnFile(w, source, 1), 'utf8');
    await absent(turnFile(w, fork, 1));

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toBe(before);
    expect(await readFile(turnFile(w, source, 1), 'utf8')).toBe(before);
    expect(lines).toEqual([]);
  });

  test('should never copy a turn after the cut, in the fork store or anywhere it could be recovered from', async () => {
    // Arrange: the source went on to a second instruction; the fork was cut through turn 1.
    const w = await world();
    const source = await started(w, 'the opening words');
    const fork = await started(w);
    await w.files.turnStore(source as never).writeTurn(source as never, 2, 'an instruction after the cut');
    const { log } = logged();

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toContain('the opening words');
    await absent(turnFile(w, fork, 2));
    expect((await w.files.turnStore(fork as never).list(fork as never, { strict: false })).map(t => t.turn)).toEqual([
      1,
    ]);
  });

  test('should keep a turn the fork wrote itself, even when the write lands after the source was listed', async () => {
    // Arrange: a delivery to the fork writes ITS turn 1 between the moment the source is read and the copy.
    const w = await world();
    const source = await started(w, 'the source opening');
    const fork = await started(w);
    const { log } = logged();
    const racing: typeof w.files = Object.create(w.files, {
      turnStore: {
        value: (id: never) => {
          const store = w.files.turnStore(id);
          if (id !== (source as never)) return store;
          return new Proxy(store, {
            get: (target, key) =>
              key === 'list'
                ? async (...args: Parameters<typeof store.list>) => {
                    const listed = await target.list(...args);
                    await w.files.turnStore(fork as never).writeTurn(fork as never, 1, 'the fork own delivery');
                    return listed;
                  }
                : Reflect.get(target, key),
          });
        },
      },
    });

    // Act
    await forkInherit(racing, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toBe('the fork own delivery');
  });

  test('should never overwrite a number the fork already holds', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'the source task');
    const fork = await started(w, 'the fork own task');
    const { log } = logged();

    // Act
    await forkInherit(w.files, log, retaining(w, source, [1]))(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toContain('the fork own task');
  });

  test('should copy nothing, and say so, when the retained conversation cannot be read', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'the source task');
    const fork = await started(w);
    const { log, lines } = logged();

    // Act
    await forkInherit(w.files, log, async () => undefined)(source as never, fork as never);

    // Assert
    await absent(turnFile(w, fork, 1));
    expect(lines).toEqual([
      'a fork could not read its retained conversation, so it took no turn documents of its source',
    ]);
  });

  test('should say so and let the fork stand when the source cannot be read', async () => {
    // Arrange
    const w = await world();
    const fork = await started(w);
    const { log, lines } = logged();

    // Act: an id the session store refuses.
    await forkInherit(w.files, log, async () => new Uint8Array())('not a session id!' as never, fork as never);

    // Assert
    expect(lines).toEqual(['a fork could not take the turn documents of its source']);
  });
});

describe('the turns a retained conversation points at', () => {
  test('should name every numbered document of any ferret folder, and nothing else', () => {
    // Arrange
    const text = [
      'Read the file /s/ferrets/sessions/mw7bp88g-00000001/turns/turn-001.md now',
      '"/s/ferrets/sessions/mw7bp88g-00000002/turns/turn-012.md"',
      '/s/ferrets/sessions/mw7bp88g-00000001/channel/queued-1.md /s/other/turns/turn-005.md',
    ].join('\n');

    // Act
    const found = pointedTurns(new TextEncoder().encode(text));

    // Assert
    expect([...found].sort((a, b) => a - b)).toEqual([1, 12]);
  });
});
