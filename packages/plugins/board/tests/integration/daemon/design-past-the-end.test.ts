/** A TASK MAY END WHILE ITS DESIGN WAITS (docs/board.md): the question stays the owner's, and what they say then still counts, over the real store. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { closeHome, design, okay, openHome, saysYes, type Told, type World, world } from './flow-world.ts';

setDefaultTimeout(60_000);
beforeAll(openHome);
afterAll(closeHome);

const waits = async (w: World, id: string) => {
  const view = await w.view(id);
  return {
    stage: (await w.flow(id)).stage,
    blocks: (view.worldBlocks ?? []).filter(each => each.freedAt === undefined).length,
    asked: w.openAsks().some(each => each.raiseKey === `board.design:${id}:v1`),
  };
};
/** Stops `f1` as the Warden does: no answer of the owner's starts it again by itself. */
const wardenStops = (w: World): void => {
  const at = w.host.clock.now();
  w.ferrets.add({ id: ferretId('f1'), state: 'stopped', stateAt: at, cause: { kind: 'stopped' } } as never);
  w.ferrets.setCauses(ferretId('f1'), {
    kind: 'read',
    causes: [{ at, act: 'stop', actor: { kind: 'warden' } } as never],
  });
};
const discovery = async (w: World, title: string): Promise<string> => {
  const id = await w.discovery(title);
  await design(w, id);
  return id;
};
const ends = async (w: World, id: string): Promise<void> =>
  okay(await w.answers(id, { answer: 'It is as it shall be.' }));

describe('a task that is done while its design waits', () => {
  test('stays asked about, its yes counts, and "Not now" leaves it done with nothing that waits', async () => {
    const w = await world();
    const yes = await discovery(w, 'Water times');
    await ends(w, yes);
    expect(await waits(w, yes)).toEqual({ stage: 'done', blocks: 1, asked: true });
    await saysYes(w, yes);
    expect(await waits(w, yes)).toEqual({ stage: 'done', blocks: 0, asked: false });
    const later = await discovery(w, 'Water times, later');
    await ends(w, later);
    await saysYes(w, later, 'not-now');
    expect(await waits(w, later)).toEqual({ stage: 'done', blocks: 0, asked: false });
    await w.host.stop();
  });

  test('a change they want after the end waits for its stopped ferret and reaches it, seven notes later; one from before the end does not', async () => {
    const told: Told = new Map();
    const w = await world(told);
    const after = await discovery(w, 'Water times');
    await ends(w, after);
    const before = await discovery(w, 'Water pipes');
    wardenStops(w);
    await saysYes(w, before, 'change', 'A shorter pipe.');
    await w.host.clock.advance(1_000);
    okay(await w.send('owner', `/${before}/stage`, { stage: 'done', reason: 'enough' }));
    await saysYes(w, after, 'change', 'A longer hose.');
    for (let at = 0; at < 7; at += 1)
      for (const id of [after, before])
        okay(await w.send('owner', `/${id}`, { action: 'note', text: `Note ${String(at)}.` }));
    await w.host.runJob('board-work-plan');
    const heard = () => [...told.values()].map(each => each.line).join('\n');
    expect(heard()).not.toContain('A longer hose.');
    w.ferrets.setState(ferretId('f1'), 'working');
    await w.host.runJob('board-work-plan');
    await w.host.settle();
    expect(heard()).toContain('A longer hose.');
    expect(heard()).not.toContain('A shorter pipe.');
    await w.host.stop();
  });
});
