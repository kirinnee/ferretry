import { describe, expect, test } from 'bun:test';
import { pairAskToolHandler } from '../../../../daemon/lib/pair-asks/tool.ts';
import type { PairAsks } from '../../../../daemon/lib/pair-asks/service.ts';

/** A ferret's call, as the dispatcher stamps it, and the person's own. */
const FERRET = { credential: { tokenClass: 'ferret', ferret: 'F1' } } as never;
const PERSON = { credential: { tokenClass: 'admin' } } as never;

const WISH = { name: 'anna’s phone', rights: 'limited', why: 'to see her ferrets on the bus' };

function handler() {
  const asked: { readonly ferret: string; readonly name: string }[] = [];
  const service = {
    ask: async (ferret: string, input: { readonly name: string }) => {
      asked.push({ ferret, name: input.name });
      return { phase: 'open', sentence: 'Waiting on the owner.' };
    },
  } as unknown as Pick<PairAsks, 'ask'>;
  return { run: pairAskToolHandler(service), asked };
}

describe('the pair_ask tool', () => {
  test('a ferret’s call asks for the ferret that made it, and answers a phase and a sentence only', async () => {
    const { run, asked } = handler();
    const answer = await run(FERRET, WISH);
    expect(asked).toEqual([{ ferret: 'F1', name: 'anna’s phone' }]);
    expect(answer.text).toBe('Waiting on the owner.');
    expect(answer.data).toEqual({ phase: 'open', sentence: 'Waiting on the owner.' });
    expect(answer.isError).toBe(false);
  });

  test('a person’s own call is refused: the owner adds a device in the app', async () => {
    const { run, asked } = handler();
    const answer = await run(PERSON, WISH);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('Only a ferret calls pair_ask');
    expect(asked).toEqual([]);
  });

  test('a call without the rights, or with a long name, is told what to give and asks nothing', async () => {
    const { run, asked } = handler();
    for (const bad of [{ name: 'x', why: 'y' }, { ...WISH, name: 'x'.repeat(41) }, undefined]) {
      const answer = await run(FERRET, bad);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain('limited or full');
    }
    expect(asked).toEqual([]);
  });
});
