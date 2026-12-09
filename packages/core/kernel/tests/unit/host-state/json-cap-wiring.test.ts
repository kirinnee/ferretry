import { afterEach, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import type { Log, LogFields } from '../../../contract/ports.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { stateOpener } from '../../../host/wiring.ts';
import { definePlugin } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';

const Blob = z.strictObject({ text: z.string() });
const blob = defineState({ name: 'blob', path: 'blob.json', store: 'json', format: 1, schema: Blob });
const manifest = definePlugin({
  id: 'demo',
  title: 'Demo',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  data: { state: [blob] },
});

const realNow = performance.now.bind(performance);
afterEach(() => {
  performance.now = realNow;
});

describe('the slow-parse log reaches the port a plugin really uses', () => {
  test('after open() a 25 ms read still logs the store id', async () => {
    const warnings: { message: string; fields?: LogFields }[] = [];
    const log: Log = {
      debug: () => {},
      info: () => {},
      warn: (message, fields) => warnings.push(fields === undefined ? { message } : { message, fields }),
      error: () => {},
      child: () => log,
    };
    const fs = createMemoryHostFs();
    const handle = stateOpener('/home/fy', fs, fixedClock(), log)(manifest);
    await handle.open();
    await handle.port.write(blob, { text: 'hello' });
    let at = 0;
    performance.now = () => (at += 25);
    expect((await handle.port.read(blob)).ok).toBe(true);
    const slow = warnings.filter(w => w.message === 'a json state document was slow to read and parse');
    expect(slow).toHaveLength(1);
    expect(slow[0]?.fields).toMatchObject({ plugin: 'demo', store: 'blob' });
  });
});
