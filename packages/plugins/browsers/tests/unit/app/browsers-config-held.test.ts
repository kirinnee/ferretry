import { describe, expect, test } from 'bun:test';
import type { CallClient } from '../../../app/lib/clients.ts';
import { heldSentences } from '../../../app/lib/browsers-config.ts';

const asking = (answer: () => unknown): CallClient => ({ call: async () => answer() }) as unknown as CallClient;

describe('heldSentences: why a held browsers.yaml save waits', () => {
  test("says the daemon's own sentences for browsers.yaml, and only that file's", async () => {
    const client = asking(() => ({
      pending: [
        { path: 'proxies.yaml', changes: ['not this one'] },
        { path: 'browsers.yaml', changes: ['the browser goes undetected', 'a second change'] },
      ],
    }));
    expect(await heldSentences(client)).toEqual(['the browser goes undetected', 'a second change']);
  });

  test('says nothing when nothing of browsers.yaml is held', async () => {
    expect(await heldSentences(asking(() => ({ pending: [] })))).toEqual([]);
  });

  test('says nothing, and does not throw, when the status cannot be read', async () => {
    expect(await heldSentences(asking(() => 'not a status'))).toEqual([]);
    expect(
      await heldSentences({
        call: async () => {
          throw new Error('this machine did not answer');
        },
      } as unknown as CallClient),
    ).toEqual([]);
  });
});
