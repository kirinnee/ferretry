import { describe, it } from 'bun:test';
import should from 'should';
import { BORDER_PART, borderLaunchSource } from '../../../daemon/lib/work/borders.ts';

const world = (text: string | undefined, focus: string | null = 'F1') => {
  const asked: unknown[] = [];
  const source = borderLaunchSource({
    focusOf: async () => (focus === null ? null : ({ id: focus } as never)),
    get: async id => (id === ('F1' as never) ? ({ id, projectId: 'shop' } as never) : undefined),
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
});
