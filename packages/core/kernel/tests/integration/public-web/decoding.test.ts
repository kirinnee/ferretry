import { expect, test } from 'bun:test';
import { httpsWebIO } from '../../../host/public-web/adapters/https.ts';
import { systemClock } from '../../../host/adapters/clock.ts';

const io = httpsWebIO(systemClock());
async function collect(body: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const part of body) parts.push(part);
  return Buffer.concat(parts).toString();
}
async function* source(): AsyncIterable<Uint8Array> {
  yield Buffer.from('plain');
}

test.each(['identity', ''])('identity content encoding (%s) preserves the streamed bytes', async encoding => {
  expect(await collect(io.decode(encoding, source()))).toBe('plain');
});

test('unknown or corrupt content encodings fail rather than returning compressed data', async () => {
  await expect(collect(io.decode('unknown', source()))).rejects.toThrow(/unsupported/);
  await expect(collect(io.decode('gzip', source()))).rejects.toThrow();
});

test('an upstream read error terminates the streaming decoder and releases the source', async () => {
  let closed = false;
  async function* broken(): AsyncIterable<Uint8Array> {
    try {
      yield new Uint8Array([0x1f, 0x8b]);
      throw new Error('fixture read failed');
    } finally {
      closed = true;
    }
  }
  await expect(collect(io.decode('gzip', broken()))).rejects.toThrow(/fixture read failed/);
  expect(closed).toBe(true);
});
