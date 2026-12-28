import { describe, it } from 'bun:test';
import should from 'should';
import { DECLINE_ENDS_REF, DeclineEnds } from '../../daemon/lib/decline-ends.ts';
import type { MachineMembersStore } from '../../daemon/lib/machine-notices.ts';

const MINUTE = 60_000;
const T0 = Date.parse('2026-12-24T12:00:00.000Z');
const at = (minutes: number): number => T0 + minutes * MINUTE;

/** A store in memory, with the ways a real one fails. */
function memory(options: { readonly read?: 'throws'; readonly write?: 'throws' } = {}) {
  let kept: Record<string, readonly string[]> = {};
  let writes = 0;
  const store: MachineMembersStore = {
    read: async () => {
      if (options.read === 'throws') throw new Error('the state file is damaged');
      return kept;
    },
    write: async members => {
      if (options.write === 'throws') throw new Error('the disk is full');
      writes += 1;
      kept = { ...members };
    },
  };
  return {
    store,
    keys: () => Object.keys(kept).sort(),
    list: (ferret: string) => kept[ferret],
    put: (ferret: string, list: readonly string[]) => {
      kept = { ...kept, [ferret]: list };
    },
    writes: () => writes,
  };
}

const declineTimes = async (ends: DeclineEnds, ferret: string, launch: string, ...minutes: number[]) => {
  for (const minute of minutes) await ends.declined(ferret, launch, at(minute));
};

describe('DeclineEnds: the ends of the Warden’s No', () => {
  it('should be kept under its own ref', () => {
    should(DECLINE_ENDS_REF).equal('warden:command-declines');
  });

  it('should leave the question alone until the third No in a row, and stand from then on', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);

    should(await ends.ended('f1', 'L1', at(0))).be.false();
    await declineTimes(ends, 'f1', 'L1', 0, 1);
    should(await ends.ended('f1', 'L1', at(2))).be.false();
    await declineTimes(ends, 'f1', 'L1', 2);

    should(await ends.ended('f1', 'L1', at(3))).be.true();
    should(await ends.ended('f2', 'L1', at(3))).be.false();
  });

  it('should count the third No whatever the commands were: the count knows only the ferret', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);

    await declineTimes(ends, 'f1', 'L1', 0, 1, 2);

    should(await ends.ended('f1', 'L1', at(2))).be.true();
  });

  it('should count from 0 after a Yes by the Warden in between', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);

    await declineTimes(ends, 'f1', 'L1', 0, 1);
    await ends.approved('f1');
    await declineTimes(ends, 'f1', 'L1', 2, 3);
    should(await ends.ended('f1', 'L1', at(4))).be.false();
    await declineTimes(ends, 'f1', 'L1', 4);

    should(await ends.ended('f1', 'L1', at(5))).be.true();
  });

  it('should count from 0 when more than 15 minutes pass between two No, and take exactly 15 as still in a row', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);

    await declineTimes(ends, 'f1', 'L1', 0, 1, 17); // 16 minutes between the second and the third
    should(await ends.ended('f1', 'L1', at(17))).be.false();
    await declineTimes(ends, 'f1', 'L1', 32, 47); // exactly 15 minutes each
    should(await ends.ended('f1', 'L1', at(47))).be.true();
  });

  it('should stop answering true once 15 minutes have passed since the last No of a row', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);
    await declineTimes(ends, 'f1', 'L1', 0, 1, 2);

    should(await ends.ended('f1', 'L1', at(17))).be.true();
    should(await ends.ended('f1', 'L1', at(17) + 1)).be.false();
  });

  it('should keep the count across a restart: a new object over the same store', async () => {
    const { store } = memory();
    await declineTimes(new DeclineEnds(store), 'f1', 'L1', 0, 1);

    const restarted = new DeclineEnds(store);
    await declineTimes(restarted, 'f1', 'L1', 2);

    should(await new DeclineEnds(store).ended('f1', 'L1', at(3))).be.true();
  });

  it('should count from 0, the 10 in an hour too, when a person answers the standing question', async () => {
    const { store, list } = memory();
    const ends = new DeclineEnds(store);
    await declineTimes(ends, 'f1', 'L1', 0, 1, 2);
    should(await ends.ended('f1', 'L1', at(3))).be.true();

    await ends.answered('f1');

    should(await ends.ended('f1', 'L1', at(3))).be.false();
    should(list('f1')).equal(undefined);
    await declineTimes(ends, 'f1', 'L1', 4, 5);
    should(await ends.ended('f1', 'L1', at(6))).be.false();
  });

  it('should end at the 10th No in 60 minutes whatever stands between them: No, Yes, No, Yes ... the 11th stands', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);

    for (let minute = 0; minute < 9; minute += 1) {
      await ends.declined('f1', 'L1', at(minute));
      await ends.approved('f1');
    }
    should(await ends.ended('f1', 'L1', at(9))).be.false();
    await ends.declined('f1', 'L1', at(9));
    await ends.approved('f1');

    should(await ends.ended('f1', 'L1', at(10))).be.true();
  });

  it('should not count No older than 60 minutes towards the 10', async () => {
    const { store } = memory();
    const ends = new DeclineEnds(store);
    for (let minute = 0; minute < 10; minute += 1) {
      await ends.declined('f1', 'L1', at(minute));
      await ends.approved('f1');
    }

    // The first No of the ten is 60 minutes old at minute 60 and drops out a minute later.
    should(await ends.ended('f1', 'L1', at(60))).be.true();
    should(await ends.ended('f1', 'L1', at(61))).be.false();
  });

  it('should start at 0 with a new launch, and a No of the new launch starts its own count', async () => {
    const { store, list } = memory();
    const ends = new DeclineEnds(store);
    await declineTimes(ends, 'f1', 'L1', 0, 1, 2);
    should(await ends.ended('f1', 'L1', at(3))).be.true();

    should(await ends.ended('f1', 'L2', at(3))).be.false();
    await ends.declined('f1', 'L2', at(3));

    should(list('f1')).containEql('L:L2').and.containEql('S:1');
    should(await ends.ended('f1', 'L2', at(4))).be.false();
    should(await ends.ended('f1', 'L1', at(4))).be.false();
  });

  it('should keep at most 10 times per ferret, the latest', async () => {
    const { store, list } = memory();
    const ends = new DeclineEnds(store);
    for (let minute = 0; minute < 14; minute += 1) await ends.declined('f1', 'L1', at(minute));

    const times = (list('f1') ?? []).filter(item => item.startsWith('N:'));
    should(times).have.length(10);
    should(times[0]).equal(`N:${String(at(4))}`);
    should(times.at(-1)).equal(`N:${String(at(13))}`);
  });

  it('should forget a ferret whose last No is older than the longest window, gone ferrets included', async () => {
    const { store, keys } = memory();
    const ends = new DeclineEnds(store);
    await ends.declined('gone', 'L1', at(0));
    await ends.declined('here', 'L1', at(30));
    should(keys()).eql(['gone', 'here']);

    await ends.declined('here', 'L1', at(61));

    should(keys()).eql(['here']);
  });

  it('should say true, and throw nothing, when the store cannot be read', async () => {
    const { store } = memory({ read: 'throws' });
    const ends = new DeclineEnds(store);

    should(await ends.ended('f1', 'L1', at(0))).be.true();
    await ends.declined('f1', 'L1', at(0));
    await ends.answered('f1');
    await ends.approved('f1');
  });

  it('should throw nothing when the store cannot be written, and count nothing it did not write', async () => {
    const { store } = memory({ write: 'throws' });
    const ends = new DeclineEnds(store);

    await ends.declined('f1', 'L1', at(0));
    await ends.declined('f1', 'L1', at(1));
    await ends.declined('f1', 'L1', at(2));
    await ends.approved('f1');

    should(await ends.ended('f1', 'L1', at(3))).be.false();
  });

  it('should say true at a list that is not ours, and a person’s answer or a new No replaces it', async () => {
    for (const bad of [
      ['hello'],
      ['L:L1', 'S:x', 'T:0'],
      ['L:L1', 'S:1', 'T:-4'],
      ['L:L1', 'S:1', 'T:5', 'N:soon'],
      ['S:1', 'T:5'],
    ]) {
      const { store, put, list } = memory();
      const ends = new DeclineEnds(store);
      put('f1', bad);
      should(await ends.ended('f1', 'L1', at(0))).be.true();

      await ends.approved('f1');
      should(list('f1')).equal(undefined);

      put('f1', bad);
      await ends.declined('f1', 'L1', at(0));
      should(list('f1')).containEql('S:1');
      should(await ends.ended('f1', 'L1', at(0))).be.false();
    }
    const { store, put, list } = memory();
    put('f1', ['hello']);
    await new DeclineEnds(store).answered('f1');
    should(list('f1')).equal(undefined);
  });

  it('should write nothing for a ferret it has never seen', async () => {
    const { store, writes } = memory();
    const ends = new DeclineEnds(store);

    await ends.answered('nobody');
    await ends.approved('nobody');

    should(writes()).equal(0);
  });

  it('should keep the No of the last hour after a Yes, and the row from 0', async () => {
    const { store, list } = memory();
    const ends = new DeclineEnds(store);
    await declineTimes(ends, 'f1', 'L1', 0, 1);

    await ends.approved('f1');

    should(list('f1'))
      .containEql('S:0')
      .and.containEql(`N:${String(at(0))}`)
      .and.containEql(`N:${String(at(1))}`);
  });
});
