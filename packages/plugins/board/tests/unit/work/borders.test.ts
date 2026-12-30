import { describe, it } from 'bun:test';
import should from 'should';
import { BORDER_PART, borderLaunchSource, StartingTasks } from '../../../daemon/lib/work/borders.ts';

const world = (
  text: string | undefined,
  focus: string | null = 'F1',
  starting = new StartingTasks(),
  assignee: string | null = null,
) => {
  const asked: unknown[] = [];
  const source = borderLaunchSource({
    focusOf: async () => (focus === null ? null : ({ id: focus } as never)),
    startingOn: ferret => starting.of(ferret),
    get: async id => (id === ('F1' as never) ? ({ id, projectId: 'shop', assignee } as never) : undefined),
    places: {
      border: async (...args) => {
        asked.push(args);
        return text;
      },
    },
  });
  return { asked, parts: async () => await source.parts({ ferret: 'nova' } as never) };
};

describe('what other plugins tell the ferret of a task at its start', () => {
  it('should be a part of its own, asked for the task the ferret works on', async () => {
    const { asked, parts } = world('Stay on the shelf Tea.');
    should(await parts()).eql([{ kind: 'instruction', id: BORDER_PART, text: 'Stay on the shelf Tea.' }]);
    should(asked).eql([[{ kind: 'task', id: 'F1', project: 'shop' }, 'work']]);
  });

  it('should add nothing when no plugin has a word, and ask nobody for a ferret with no task', async () => {
    should(await world(undefined).parts()).eql([]);
    for (const focus of [null, 'F9']) {
      const { asked, parts } = world('never', focus);
      should(await parts()).eql([]);
      should(asked).eql([]);
    }
  });

  it('should reach the FIRST start too, before the task is the ferret’s own: the start names it', async () => {
    const starting = new StartingTasks();
    starting.note({ ferret: 'other' as never, card: 'F9' as never });
    starting.note({ ferret: 'nova' as never });
    should(await world('Stay.', null, starting).parts()).eql([]);
    starting.note({ ferret: 'nova' as never, card: 'F1' as never });
    should(await world('Stay.', null, starting).parts()).eql([{ kind: 'instruction', id: BORDER_PART, text: 'Stay.' }]);
  });

  it('should say nothing of a start whose task is over: it was the ferret’s own, and it works on none now', async () => {
    const starting = new StartingTasks();
    starting.note({ ferret: 'nova' as never, card: 'F1' as never });
    const over = world('Stay.', null, starting, 'nova');
    should(await over.parts()).eql([]);
    should(over.asked).eql([]);
    should((await world('Stay.', null, starting, 'other').parts()).length).equal(1);
    should((await world('Stay.', 'F1', starting, 'nova').parts()).length).equal(1);
  });

  it('should forget the oldest start past two hundred, and keep the newest', () => {
    const starting = new StartingTasks();
    for (let at = 0; at <= 200; at += 1) starting.note({ ferret: `f${String(at)}` as never, card: 'F1' as never });
    should([starting.of('f0'), starting.of('f1'), starting.of('f200')]).eql([undefined, 'F1', 'F1']);
  });
});
