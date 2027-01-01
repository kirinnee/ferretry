import { describe, it } from 'bun:test';
import should from 'should';
import type { RunnerHandle } from '../../../../../contract/index.ts';
import { FLEET_NOW, fleetOf } from '../../../../support/daemon/turn-watch-fleet.ts';

/**
 * WHICH TERMINALS DREW, as the mounted watch asks it: one question for all of a runner's terminals, never one per ferret,
 * and an answer that is missing or late costs a quiet ferret nothing but the wait it had before.
 */
const still = () => undefined;
const SECOND = Date.parse(FLEET_NOW) / 1_000;

describe('which terminals drew', () => {
  it('should be one question a tick for a hundred quiet ferrets, and bring only the one that drew', async () => {
    // Arrange
    let asked = 0;
    const drew = new Map<RunnerHandle, number>();
    const fleet = await fleetOf(
      'your-turn',
      100,
      {},
      {
        drewAt: async () => {
          asked += 1;
          return drew;
        },
      },
    );
    const handles = [...fleet.records.values()].map(record => record.handle as RunnerHandle);
    for (const handle of handles) drew.set(handle, SECOND - 60);
    for (let tick = 0; tick < 31; tick += 1) await fleet.tick(still, tick);
    should(asked).be.belowOrEqual(31);
    const looks = () => fleet.runner.looked;
    // To the end of a round of looks, so that none is due by itself.
    for (let before = looks().length; looks().length === before; ) await fleet.tick(still, 0);
    const before = looks().length;

    // Act
    drew.set(handles[42]!, SECOND + 3_600);
    await fleet.tick(still, 0);

    // Assert
    should(looks().slice(before)).deepEqual([handles[42]]);
  });

  it('should go on without an answer that does not come, say so once, and not ask again while it waits', async () => {
    // Arrange: the terminals never answer.
    let asked = 0;
    const fleet = await fleetOf(
      'your-turn',
      3,
      {},
      {
        drewAt: async () => {
          asked += 1;
          return await new Promise<undefined>(() => undefined);
        },
      },
    );

    // Act
    for (let tick = 0; tick < 30; tick += 1) await fleet.tick(still, tick);

    // Assert
    should(asked).equal(1);
    should(fleet.log.lines.filter(line => line.message.includes('which of them drew'))).have.length(1);
    const looks = fleet.runner.looked.length;
    should(looks).be.within(3 * 6, 3 * 10);
  });
});
