import { describe, expect, test } from 'bun:test';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { counted, settle } from '../../../src/testing/relay.ts';

/** `settle()` of the relay tests: it waits for cryptography however late it answers, and it ends. */

/** Cryptography whose digest answers when the test says so. */
const heldDigest = () => {
  const held = Promise.withResolvers<ArrayBuffer>();
  const subtle = { digest: () => held.promise } as unknown as SubtleCrypto;
  return { crypto: new WebCryptoRelayCrypto(counted(subtle)), held };
};

/** The event loop's own turns, as many as asked for. */
const turns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('settle', () => {
  test('waits for a digest that answers later than its quiet turns', async () => {
    const { crypto, held } = heldDigest();
    const order: string[] = [];
    const digest = crypto.sha256(new Uint8Array(1)).then(() => order.push('digest'));
    const settled = settle(5).then(() => order.push('settled'));

    await turns(20);
    expect(order).toEqual([]);

    held.resolve(new ArrayBuffer(32));
    await Promise.all([digest, settled]);
    expect(order).toEqual(['digest', 'settled']);
  });

  test('a digest that is refused is no longer waited for', async () => {
    const { crypto, held } = heldDigest();
    const digest = crypto.sha256(new Uint8Array(1));
    held.reject(new Error('refused'));

    await expect(digest).rejects.toThrow('refused');
    await settle(5);
  });

  test('a digest that never answers ends in a failure that names it, and the next settle is clean', async () => {
    const { crypto } = heldDigest();
    void crypto.sha256(new Uint8Array(1));

    await expect(settle(5, 20)).rejects.toThrow('still under way after 25 turns (digest)');
    await settle(5);
  });
});
