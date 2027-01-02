import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { world } from './flow-world.ts';

setDefaultTimeout(60_000);

/**
 * WHO IS TOLD THAT A TASK CAN GO AHEAD, over the real Board half: one ship frees six tasks, and the hearing rule names ONE ferret for each.
 * Ada and Bo are interactive. Cy and Di are automatic helpers started by Ada, and Ed an automatic helper started by Cy. Ada's own tasks are told to
 * Ada in one message; a task an automatic ferret holds is told to that ferret, whose own work waits.
 */
const ID = {
  ada: ferretId('ada'),
  bo: ferretId('bo'),
  cy: ferretId('cy'),
  di: ferretId('di'),
  ed: ferretId('ed'),
} as const;
const GONE = 'can go ahead';

const fleet = async () => {
  const w = await world();
  w.ferrets.add({ id: ID.ada, mode: 'interactive' });
  w.ferrets.add({ id: ID.bo, mode: 'interactive' });
  w.ferrets.add({ id: ID.cy, mode: 'auto', parent: ID.ada });
  w.ferrets.add({ id: ID.di, mode: 'auto', parent: ID.ada });
  w.ferrets.add({ id: ID.ed, mode: 'auto', parent: ID.cy });
  const blocker = await w.wish('Dig the beds', 'The beds are dug.');
  /** A task that waits on the blocker until it is shipped. */
  const waits = async (title: string, owner: string, assignee: string | null): Promise<string> => {
    const id = await w.wish(title, `${title}.`);
    await w.change(id, {}, { owner, assignee, dependsOn: [{ task: { id: blocker }, until: 'shipped' }] });
    return id;
  };
  const told = async (ferret: keyof typeof ID): Promise<readonly string[]> =>
    (await w.talk.sends(ID[ferret])).sends.map(each => each.message).filter(each => each.includes(GONE));
  const counts = async (): Promise<Record<string, number>> =>
    Object.fromEntries(
      await Promise.all(
        (Object.keys(ID) as (keyof typeof ID)[]).map(async each => [each, (await told(each)).length] as const),
      ),
    );
  const sweeps = async (): Promise<void> => {
    await w.host.runJob('board-sweep');
    await w.host.settle();
  };
  const ships = async (): Promise<void> => {
    await w.change(blocker, { stage: 'built' }, { laneId: 'built' });
    await sweeps();
  };
  return { ...w, waits, told, counts, sweeps, ships };
};

describe('a ship frees tasks of several ferrets', () => {
  test('should tell each task to the one ferret the rule names, and all of one hearer in ONE message', async () => {
    const w = await fleet();
    const mine = await w.waits('Lay the path', 'ada', null);
    const more = await w.waits('Plant the beans', 'ada', null);
    const cys = await w.waits('Water the beans', 'ada', 'cy');
    const eds = await w.waits('Stake the beans', 'ada', 'ed');
    const dis = await w.waits('Weed the beans', 'ada', 'di');
    const bos = await w.waits('Mow the grass', 'bo', null);
    // While it is not shipped nobody is told anything; the sweep only learns what waits.
    await w.sweeps();
    expect(await w.counts()).toEqual({ ada: 0, bo: 0, cy: 0, di: 0, ed: 0 });

    await w.ships();

    expect(await w.counts()).toEqual({ ada: 1, bo: 1, cy: 1, di: 1, ed: 1 });
    const [toAda] = await w.told('ada');
    expect([mine, more].every(id => toAda?.includes(`&${id}`))).toBe(true);
    expect([cys, eds, dis, bos].some(id => toAda?.includes(`&${id}`))).toBe(false);
    expect((await w.told('cy'))[0]).toContain(`&${cys}`);
    expect((await w.told('ed'))[0]).toContain(`&${eds}`);
    expect((await w.told('di'))[0]).toContain(`&${dis}`);
    expect((await w.told('bo'))[0]).toContain(`&${bos}`);
    // Said once: the next looks say nothing more, to anybody.
    await w.sweeps();
    await w.sweeps();
    expect(await w.counts()).toEqual({ ada: 1, bo: 1, cy: 1, di: 1, ed: 1 });
    await w.host.stop();
  });

  test('should tell the hearer of a helper when that helper is done with for good: its own work does not wait any more', async () => {
    const w = await fleet();
    const cys = await w.waits('Water the beans', 'ada', 'cy');
    await w.sweeps();
    w.ferrets.add({
      id: ID.cy,
      mode: 'auto',
      parent: ID.ada,
      state: 'stopped',
      cause: { kind: 'completed' } as never,
    });
    await w.ships();
    expect(await w.counts()).toEqual({ ada: 1, bo: 0, cy: 0, di: 0, ed: 0 });
    expect((await w.told('ada'))[0]).toContain(`&${cys}`);
    await w.host.stop();
  });

  test('should tell nobody when no ferret hears it, and ask nothing again', async () => {
    const w = await fleet();
    await w.waits('Mow the grass', 'fi', null);
    w.ferrets.add({ id: ferretId('fi'), mode: 'auto' });
    await w.sweeps();
    await w.ships();
    await w.sweeps();
    expect(await w.counts()).toEqual({ ada: 0, bo: 0, cy: 0, di: 0, ed: 0 });
    await w.host.stop();
  });
});
