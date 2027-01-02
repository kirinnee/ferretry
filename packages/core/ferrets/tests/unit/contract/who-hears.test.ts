import { describe, expect, test } from 'bun:test';
import { type HearerFacts, whoHears } from '../../../contract/who-hears.ts';

/** A small world: the interactive lead Ada, a second interactive ferret Bo, Ada's automatic helpers Cy and Di, and Cy's helper Ed. */
const world = (over: Record<string, HearerFacts | undefined> = {}) => {
  const facts: Record<string, HearerFacts | undefined> = {
    ada: { mode: 'interactive' },
    bo: { mode: 'interactive' },
    cy: { mode: 'auto', parent: 'ada' },
    di: { mode: 'auto', parent: 'ada' },
    ed: { mode: 'auto', parent: 'cy' },
    ...over,
  };
  const asked: string[] = [];
  return {
    asked,
    read: async (ferret: string) => {
      asked.push(ferret);
      return facts[ferret];
    },
  };
};

describe('who hears', () => {
  test('an interactive ferret that owns the thing hears it itself, and nobody is looked up beyond it', async () => {
    const { read, asked } = world();
    expect(await whoHears('bo', read)).toEqual({ hearer: 'bo', because: 'owner-ferret' });
    expect(asked).toEqual(['bo']);
  });

  test('an automatic helper goes up its leads to the first interactive one, and stops there', async () => {
    const { read } = world();
    expect(await whoHears('cy', read)).toEqual({ hearer: 'ada', because: 'interactive-above' });
    expect(await whoHears('ed', read)).toEqual({ hearer: 'ada', because: 'interactive-above' });
  });

  test('a second interactive ferret of the same project is never told of the first one`s helper', async () => {
    const { read } = world();
    expect((await whoHears('di', read)).hearer).toBe('ada');
  });

  test('no interactive one above: the nearest lead still there, else nobody', async () => {
    const { read } = world({ ada: { mode: 'auto' } });
    expect(await whoHears('ed', read)).toEqual({ hearer: 'cy', because: 'nearest-lead' });
    expect(await whoHears('ada', read)).toEqual({ hearer: undefined, because: 'nobody' });
  });

  test('an ended ferret hears nothing: it is skipped, and the next interactive one above is told', async () => {
    const { read } = world({ cy: { mode: 'interactive', parent: 'ada', ended: true } });
    expect(await whoHears('cy', read)).toEqual({ hearer: 'ada', because: 'interactive-above' });
    expect(await whoHears('ed', read)).toEqual({ hearer: 'ada', because: 'interactive-above' });
  });

  test('a lead that cannot be read ends the walk, and the nearest lead that was read is the hearer', async () => {
    const { read } = world({ cy: { mode: 'auto', parent: 'gone' } });
    expect(await whoHears('ed', read)).toEqual({ hearer: 'cy', because: 'nearest-lead' });
  });

  test('a ferret nobody knows hears nothing', async () => {
    const { read } = world();
    expect(await whoHears('nobody-knows', read)).toEqual({ hearer: undefined, because: 'nobody' });
  });

  test('a loop in the parents ends at the first repeat', async () => {
    const { read } = world({ ada: { mode: 'auto', parent: 'cy' } });
    expect(await whoHears('ed', read)).toEqual({ hearer: 'cy', because: 'nearest-lead' });
  });

  test('a reader that fails is an error for the caller, not "nobody"', async () => {
    await expect(whoHears('cy', async () => Promise.reject(new Error('cannot read')))).rejects.toThrow('cannot read');
  });
});
