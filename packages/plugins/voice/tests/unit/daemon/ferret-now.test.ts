import { describe, expect, test } from 'bun:test';
import type { FerretPrompt } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { ferretNow } from '../../../daemon/lib/stream/ferret-now.ts';

type Said = readonly [role: 'user' | 'assistant' | 'tool', text: string];

/** A ferret whose record says `prompt`, and whose conversation says `said` (`null`: it cannot be read). */
const ask = async (
  prompt: FerretPrompt | undefined,
  {
    said = [['assistant', 'I look at the build.']],
    card = false,
  }: { said?: readonly Said[] | null; card?: boolean } = {},
) => {
  const talk = {
    question: async () => (card ? { id: 'q1' } : undefined),
    transcript: async () =>
      said === null
        ? { ok: false, error: { code: 'not_found' } }
        : { ok: true, value: { messages: said.map(([role, text]) => ({ role, text })) } },
  };
  return await ferretNow(
    { prompt: async () => prompt, conversation: () => talk as never, clock: fixedClock() },
    'fer-1',
  );
};
const WORKS: FerretPrompt = { turnState: 'working' };

describe('whether a ferret waits for the person or works', () => {
  test('its own record says it: working, its turn over, or a dialog open', async () => {
    expect(await ask(WORKS)).toBe('works');
    expect(await ask({ turnState: 'your-turn' })).toBe('waits');
    expect(await ask({ turnState: 'needs-input' })).toBe('waits');
    expect(await ask({ ...WORKS, dialog: { kind: 'choice' } })).toBe('waits');
    expect(await ask({ ...WORKS, permissionRequest: { tool: 'Bash' } })).toBe('waits');
  });

  test('a question asked WHILE it works counts as waiting: an open card, or a last message that ends by asking', async () => {
    expect(await ask(WORKS, { card: true })).toBe('waits');
    for (const text of [
      'Shall I ship it?',
      '**Shall I ship it?**',
      'I have two ways.\n<voice>Shall I take the first?</voice>',
      '<voice>Shall I take the first?</voice>\nDetails are below.',
    ])
      expect(
        await ask(WORKS, {
          said: [
            ['assistant', text],
            ['tool', 'ls'],
          ],
        }),
      ).toBe('waits');
  });

  test('a question the person has answered since, or one in the middle, is no question any more', async () => {
    expect(
      await ask(WORKS, {
        said: [
          ['assistant', 'Shall I?'],
          ['user', 'yes'],
        ],
      }),
    ).toBe('works');
    expect(await ask(WORKS, { said: [['assistant', 'Why? Because the lock was held.']] })).toBe('works');
  });

  test('what cannot be read is not known', async () => {
    expect(await ask(undefined)).toBe('unknown');
    expect(await ask({})).toBe('unknown');
    expect(await ask({ ...WORKS, unreadable: true })).toBe('unknown');
    expect(await ask(WORKS, { said: null })).toBe('unknown');
    expect(await ask(WORKS, { said: [] })).toBe('unknown');
    expect(
      await ask(WORKS, {
        said: [
          ['tool', 'ls'],
          ['tool', 'cat'],
        ],
      }),
    ).toBe('unknown');
    const clock = fixedClock();
    const broken = { prompt: () => Promise.reject(new Error('gone')), conversation: () => undefined, clock };
    expect(await ferretNow(broken, 'fer-1')).toBe('unknown');
    expect(await ferretNow({ ...broken, prompt: async () => WORKS }, 'fer-1')).toBe('unknown');
  });

  test('an answer that does not come is not known after half a second, so no turn waits for it', async () => {
    const clock = fixedClock();
    const never = new Promise<FerretPrompt | undefined>(() => undefined);
    const answer = ferretNow({ prompt: () => never, conversation: () => undefined, clock }, 'fer-1');
    await clock.advance(500);
    expect(await answer).toBe('unknown');
  });
});
