import { describe, expect, it } from 'bun:test';
import { askPasskeyFirst } from '../../../app/lib/passkey-first.ts';

describe('the passkey question before a secret is written', () => {
  const place = (kind: 'open' | 'step-up' | 'locked', asked: string[] = []) => ({
    daemon: 'd1',
    authority: (capability: string, axis: string) => {
      asked.push(`${capability}/${axis}`);
      return { kind };
    },
  });

  it('is asked for this machine only when writing a secret needs it, and says what came of it', async () => {
    const asks: unknown[] = [];
    const looked: string[] = [];
    const ask = (answer: boolean) => async (daemon: string, request: object) => {
      asks.push([daemon, request]);
      return answer;
    };

    expect(await askPasskeyFirst(place('step-up', looked), ask(true), 'saving this key')).toBe('confirmed');
    expect(await askPasskeyFirst(place('step-up'), ask(false), 'saving this key')).toBe('dismissed');
    expect(asks).toEqual([
      ['d1', { act: 'saving this key' }],
      ['d1', { act: 'saving this key' }],
    ]);
    expect(looked).toEqual(['secrets/configure']);
  });

  it('is not asked when it is not needed, or when nothing here can ask', async () => {
    const never = async (): Promise<boolean> => {
      throw new Error('asked');
    };
    for (const kind of ['open', 'locked'] as const)
      expect(await askPasskeyFirst(place(kind), never, 'x')).toBe('not-needed');
    expect(await askPasskeyFirst(place('step-up'), undefined, 'x')).toBe('not-needed');
    expect(await askPasskeyFirst(null, never, 'x')).toBe('not-needed');
  });
});
