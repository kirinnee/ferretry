import { describe, expect, test } from 'bun:test';
import { OldDrawings } from '../../../../daemon/turns/lib/old-drawings.ts';

const F = '`'.repeat(3);
const said = (text: string, role = 'assistant') => ({ kind: 'message', role, text });
const OLD = said(`The beds:\n${F}mermaid\nA-->B\n${F}`);

const world = (events: readonly ReturnType<typeof said>[] | undefined, leaves: boolean[] = []) => {
  const seen = { reads: 0, left: [] as string[], warned: [] as string[] };
  const looker = new OldDrawings({
    tail: async () => {
      seen.reads += 1;
      return events;
    },
    leave: async ferret => {
      seen.left.push(ferret);
      return leaves.shift() ?? true;
    },
    warn: message => void seen.warned.push(message),
  });
  return { looker, seen };
};

describe('a ferret that still draws in an old language', () => {
  test('is told once, and its chat is not read for it again', async () => {
    const { looker, seen } = world([said('hello', 'user'), OLD, said('done')]);
    await looker.look('f1');
    await looker.look('f1');
    expect(seen).toEqual({ reads: 1, left: ['f1'], warned: [] });
    await looker.look('f2');
    expect(seen.left).toEqual(['f1', 'f2']);
  });

  test.each([
    ['one that only talks about it', [said('Mermaid is gone; `mermaid` shows as code.')]],
    ['one whose drawing a person typed', [{ ...OLD, role: 'user' }]],
    ['one that draws in the new way', [said(`${F}graph\na -> b\n${F}`)]],
    ['one with nothing to read', undefined],
  ])('%s hears nothing', async (_who, events) => {
    const { looker, seen } = world(events);
    await looker.look('f1');
    expect(seen.left).toEqual([]);
  });

  test('a line that could not be left is left after the next round', async () => {
    const { looker, seen } = world([OLD], [false, true]);
    await looker.look('f1');
    await looker.look('f1');
    await looker.look('f1');
    expect(seen.left).toEqual(['f1', 'f1']);
  });

  test('a chat that cannot be read breaks no round: it is written down', async () => {
    const warned: string[] = [];
    const looker = new OldDrawings({
      tail: () => Promise.reject(new Error('the file is gone')),
      leave: async () => true,
      warn: message => void warned.push(message),
    });
    await looker.look('f1');
    expect(warned).toEqual(['conversation could not look for old drawings of f1: Error: the file is gone']);
  });
});
