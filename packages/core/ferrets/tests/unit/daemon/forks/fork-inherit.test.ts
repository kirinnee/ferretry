import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { forkInherit } from '../../../../daemon/features/forks.feature.ts';
import { started, turnFile, world } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * What a fork keeps of its source's session folder, over REAL ferret folders (the deliver fixture's): the person's first
 * message travels as `turns/turn-001.md` and the conversation names it by path, so the chat can show the person's words in
 * the fork only when the fork's own folder holds the same document under the same number.
 */

const logged = () => {
  const lines: string[] = [];
  return { lines, log: { warn: (message: string) => void lines.push(message) } };
};

describe('a fork takes the turn documents of its source', () => {
  test('should hold the source turn-001 under the same number, with the source untouched', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'say hello to the sweep');
    const fork = await started(w);
    const { log, lines } = logged();
    const before = await readFile(turnFile(w, source, 1), 'utf8');
    await expect(readFile(turnFile(w, fork, 1), 'utf8')).rejects.toThrow();

    // Act
    await forkInherit(w.files, log)(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toBe(before);
    expect(await readFile(turnFile(w, source, 1), 'utf8')).toBe(before);
    expect(lines).toEqual([]);
  });

  test('should never overwrite a number the fork already holds', async () => {
    // Arrange
    const w = await world();
    const source = await started(w, 'the source task');
    const fork = await started(w, 'the fork own task');
    const { log } = logged();

    // Act
    await forkInherit(w.files, log)(source as never, fork as never);

    // Assert
    expect(await readFile(turnFile(w, fork, 1), 'utf8')).toContain('the fork own task');
  });

  test('should say so and let the fork stand when the source cannot be read', async () => {
    // Arrange
    const w = await world();
    const fork = await started(w);
    const { log, lines } = logged();

    // Act: an id the session store refuses.
    await forkInherit(w.files, log)('not a session id!' as never, fork as never);

    // Assert
    expect(lines).toEqual(['a fork could not take the turn documents of its source']);
  });
});
