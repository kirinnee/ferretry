/**
 * The Codex rollout reader masks every string of an entry's `data`, arrays included: a tool call whose input holds a list
 * (a command's argv) is masked item by item, with the secret planted in the list.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { cleanup, F1, header, line, MASK, SECRET, world } from '../support/rollouts-world.ts';

afterEach(cleanup);

describe('Codex masks a secret inside a list of an entry’s data', () => {
  test('a tool call’s argv is masked item by item and the shape stays a list', async () => {
    const w = await world({ async: true });
    await w.rollouts.launched(w.specOf('f1'));
    const call = line('response_item', {
      type: 'function_call',
      name: 'shell',
      call_id: 'call-1',
      arguments: JSON.stringify({ command: ['echo', SECRET, ['nested', SECRET]], ok: true, n: 3 }),
    });
    await writeFile(w.file, `${header('native-a', w.agent('f1'))}${call}`);

    const read = await w.rollouts.transcript.read(F1);

    expect(JSON.stringify(read)).not.toContain(SECRET);
    const text = JSON.stringify(read);
    expect(text).toContain(`["echo","${MASK}",["nested","${MASK}"]]`);
    expect(text).toContain('"ok":true');
  });
});
