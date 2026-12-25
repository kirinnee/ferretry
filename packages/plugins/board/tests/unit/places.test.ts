import { describe, it } from 'bun:test';
import should from 'should';
import { boardPlaces } from '../../daemon/places.ts';

const task = { kind: 'task', id: 'F1' } as const;
const ask = async (places: ReturnType<typeof boardPlaces>) => [
  await places.says({ verb: 'done', stage: 'done', task }),
  await places.planLines({ task, version: 1, markdown: '' }),
  await places.border(task, 'work'),
];

describe('the general places as the Board asks them', () => {
  it('should be empty where nobody provides them, and what is provided from the moment it is', async () => {
    let on = false;
    const provided = {
      says: async () => ['Tea.'],
      planLines: async () => [{ text: 'Stays on Tea', by: 'shelves' }],
      border: async () => 'Stay on Tea.',
    } as never;
    const places = boardPlaces(() => (on ? provided : undefined));
    should(await ask(places)).eql([[], [], undefined]);
    on = true;
    should(await ask(places)).eql([['Tea.'], [{ text: 'Stays on Tea', by: 'shelves' }], 'Stay on Tea.']);
  });
});
