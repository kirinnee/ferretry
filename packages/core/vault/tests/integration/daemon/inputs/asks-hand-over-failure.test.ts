import { describe, expect, test } from 'bun:test';
import { InputAsksAdapter } from '../../../../daemon/adapters/inputs/asks.ts';

describe('InputAsksAdapter hand-over when Asks cannot raise the notice', () => {
  test('a notify that rejects is swallowed: the hand-over resolves and nothing is thrown', async () => {
    let attempts = 0;
    const asks = {
      notify: async () => {
        attempts += 1;
        throw new Error('asks is down');
      },
    } as unknown as ConstructorParameters<typeof InputAsksAdapter>[0];
    const adapter = new InputAsksAdapter(asks, { promptOf: async () => undefined });

    await expect(adapter.handOver('f1', 'key-1', 'Ferretry stopped asking for codes.')).resolves.toBeUndefined();
    expect(attempts).toBe(1);
  });
});
