import { describe, expect, test } from 'bun:test';
import { nextId, settle, tailRig } from './support.ts';

const FILE = '/h/oak.jsonl';

describe('an error record through the Tail host', () => {
  test('a record of the error kind is logged and read back over the wire with its words', async () => {
    // Arrange
    const rig = tailRig();
    rig.host.start();
    const { peer } = await rig.connect();
    rig.files.append(FILE, `${JSON.stringify({ id: 'e1', text: 'rate limit reached', kind: 'error' })}\n`);

    // Act
    await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file: FILE });
    for (let turn = 0; turn < 6; turn += 1) await settle();
    const read = await peer.call(nextId(), 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });

    // Assert
    expect(read.ok && read.value.records.map(record => [record.recordId, record.kind, record.text])).toEqual([
      ['e1', 'error', 'rate limit reached'],
    ]);
  });
});
