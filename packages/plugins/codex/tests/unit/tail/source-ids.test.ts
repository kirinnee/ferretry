import { expect, test } from 'bun:test';
import { bytesOf, event, item, read } from './support.ts';

test('offset fallback ids include the rollout identity for every id-less record kind', () => {
  const entries = [
    event('user_message', { message: 'invented prompt' }),
    item('message', { role: 'assistant', content: [{ type: 'output_text', text: 'invented answer' }] }),
    event('task_started'),
    event('task_complete'),
    event('turn_aborted'),
    { type: 'compacted' },
  ];
  for (const entry of entries) {
    const bytes = bytesOf(entry);
    const first = read(bytes, { file: '/demo/a.jsonl' });
    const second = read(bytes, { file: '/demo/b.jsonl' });
    expect(first.records).toHaveLength(1);
    expect(first.records[0]!.recordId).not.toBe(second.records[0]!.recordId);
    expect(read(bytes, { file: '/demo/a.jsonl' }).records).toEqual(first.records);
    const oldObject = read(bytes, { file: '/demo/a.jsonl', identity: '1111111111111111' });
    const newObject = read(bytes, { file: '/demo/a.jsonl', identity: '2222222222222222' });
    expect(oldObject.records[0]!.recordId).not.toBe(newObject.records[0]!.recordId);
  }
});
