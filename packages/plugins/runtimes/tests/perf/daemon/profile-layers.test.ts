/**
 * R2: `layers()`, `profiles()` and `changeProfileLayers()` on a 20-deep lattice of shared bases (about a million paths)
 * answer at once. What they answer is tests/unit/daemon/profile-layers.test.ts, on a 4-deep lattice; this file holds
 * only the time. Each call is timed many times on one world (the add and the remove-everywhere undo each other, so
 * every call meets the same lattice) and judged as a percentile.
 */
import { afterEach, describe, it } from 'bun:test';
import { callProblems, P99_CALLS, timeCalls } from '@ferretry/std/testing/gaps';
import should from 'should';
import { RuntimeIdSchema } from '../../../contract/index.ts';
import { lattice, owner, stopWorlds, world } from '../../support/profile-layers-world.ts';

afterEach(stopWorlds);

const DEADLINE_MS = 1000;

describe('R2 layers — a lattice of shared bases is judged at once', () => {
  const runtime = RuntimeIdSchema.parse('work');

  it('R2 should resolve a 20-deep lattice (about a million paths) at once', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a0' } },
      profiles: lattice(20),
    });

    // Act
    const { durations, last: layers } = await timeCalls(async () => await runtimes.layers(runtime));

    // Assert — an expansion per path would take minutes.
    should(layers?.mcp.length).equal(41);
    should(new Set(layers?.mcp).size).equal(41);
    should(layers?.mcp.at(-1)).equal('a0');
    should(callProblems(durations, DEADLINE_MS)).deepEqual([]);
  });

  it('R2 should list the profiles and change one of a 20-deep lattice (about a million paths) at once', async () => {
    // Arrange
    const { port: runtimes } = await world({
      runtimes: { work: { login: 'claude-you', profile: 'a0' } },
      profiles: lattice(20),
    });

    // Act
    const listedDurations: number[] = [];
    const addedDurations: number[] = [];
    const removedDurations: number[] = [];
    let listed: Awaited<ReturnType<typeof runtimes.profiles>> | undefined;
    let added: Awaited<ReturnType<typeof runtimes.changeProfileLayers>> | undefined;
    let removed: Awaited<ReturnType<typeof runtimes.changeProfileLayers>> | undefined;
    for (let call = 0; call < P99_CALLS; call += 1) {
      const listedAt = performance.now();
      listed = await runtimes.profiles();
      listedDurations.push(performance.now() - listedAt);
      const addedAt = performance.now();
      added = await runtimes.changeProfileLayers({ kind: 'add', profile: 'a0', layer: 'mcp/extra' }, owner);
      addedDurations.push(performance.now() - addedAt);
      const removedAt = performance.now();
      removed = await runtimes.changeProfileLayers({ kind: 'remove-everywhere', layer: 'mcp/extra' }, owner);
      removedDurations.push(performance.now() - removedAt);
    }

    // Assert
    should(listed?.length).equal(42);
    should(added).deepEqual({ kind: 'written', profiles: ['a0'] });
    should(removed).deepEqual({ kind: 'written', profiles: ['a0'] });
    should(callProblems(listedDurations, DEADLINE_MS)).deepEqual([]);
    should(callProblems(addedDurations, DEADLINE_MS)).deepEqual([]);
    should(callProblems(removedDurations, DEADLINE_MS)).deepEqual([]);
  });
});
