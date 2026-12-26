import { describe, expect, it } from 'bun:test';
import { digestOf, facts, SPEC } from '../support/rounds-facts.ts';
import { act, rebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;

describe('a loop whose task is no longer the one it was started for', () => {
  it.each([
    ['moved to a lane the loop does not work on', 'superseded', 'F12 is superseded'],
    ['with no work block on the Board', undefined, 'F12 is not on the board’s work lanes'],
  ] as const)('should stop, and say where the task is, when it is %s', async (_name, stage, said) => {
    const r = await rebuildRig();
    await r.tick();

    r.fakes.task = facts({ stage });
    await r.tick();

    expect(await r.run()).toMatchObject({ state: 'stopped', reason: said });
    expect(r.fakes.live()).toEqual([]);
  });

  it('should stop, and say to start again, when the plan was changed after the first build began', async () => {
    const r = await rebuildRig();
    await r.tick();
    const changed = SPEC.replace('Refuse a blank name.', 'Refuse a blank or an odd name.');

    r.fakes.task = facts({ specMarkdown: changed, specDigest: digestOf(changed) });
    await r.tick();

    expect(await r.run()).toMatchObject({
      state: 'stopped',
      reason: 'the plan changed: start the loop again on the new one',
    });
  });
});

describe('a builder that has finished', () => {
  it('should be waited for, and the loop say so, while a ferret it started still runs and cannot be stopped', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.seated[0]?.ferret ?? '';
    await act(r, {});
    r.fakes.stubborn.add(builder);

    await r.tick();

    expect((await r.run())?.state).toBe('active');
    expect((await r.told()).some(text => text.includes('trouble with the end of the builder'))).toBe(true);

    r.fakes.stubborn.clear();
    r.fakes.advance(MINUTE);
    await r.tick();

    expect(r.fakes.live('review')).not.toEqual([]);
  });
});

describe('a round whose build is gone from its row', () => {
  it.each(['reviewing', 'judging', 'designing'] as const)(
    'should be closed as not finished, with the reason, when it stands %s',
    async state => {
      const r = await rebuildRig();
      await r.tick();
      await act(r, {});
      await r.tick();
      await r.w.db.exec(`UPDATE rounds SET state = '${state}', head_sha = NULL WHERE task = 'F12' AND n = 1`);

      await r.tick();

      expect(await r.told()).toContain(
        'Round 1 was not finished: the build is not there any more. Round 2 begins by itself with a new builder.',
      );
      expect(await r.rounds.round('F12', 1)).toMatchObject({ state: 'closed', missed: true });
      expect((await r.round())?.n).toBe(2);
    },
  );
});

describe('a step that keeps failing', () => {
  it('should say, and go on, when the run cannot be read again to be stopped', async () => {
    const r = await rebuildRig();
    r.fakes.board.facts = async () => {
      throw new Error('the Board is down');
    };
    await r.tick();
    r.fakes.advance(11 * MINUTE);
    const get = r.runs.get.bind(r.runs);
    let reads = 0;
    r.runs.get = async (task: string) => {
      reads += 1;
      if (reads === 1) return await get(task);
      throw new Error(`db down for ${task}`);
    };

    await r.tick();

    expect(r.fakes.warnings.some(each => each.includes('a loop that fails could not be stopped yet'))).toBe(true);
    r.runs.get = get;
  });
});
