import { expect, test } from 'bun:test';
import { agentRuns, transcriptItems, type TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
const row = (id: string, kind: TranscriptEntry['kind'], at = 0): TranscriptEntry => ({
  id,
  kind,
  text: `Invented ${id}`,
  at,
});
test('settled presentation items keep identity while only newly answered items change', () => {
  const first = [row('u', 'user'), row('a', 'assistant'), row('u2', 'user')];
  const before = transcriptItems(first),
    after = transcriptItems([...first, row('a2', 'assistant')]);
  expect(after[0]).toBe(before[0]);
  expect(before[1]?.answered).toBeUndefined();
  expect(after[1]?.answered).toBe(true);
  expect(after[1]).not.toBe(before[1]);
  expect(transcriptItems([...first, row('ignored', 'notice')])[0]).toBe(before[0]);
});
test('reused run marks never mutate an earlier reading and still bridge tools or close at a new speaker or a long gap', () => {
  const first = [row('a', 'assistant')];
  const before = agentRuns(transcriptItems(first));
  const after = agentRuns(
    transcriptItems([
      ...first,
      row('tool', 'tool'),
      row('a2', 'assistant'),
      row('u', 'user'),
      row('a3', 'assistant'),
      row('a4', 'assistant', 700_000),
    ]),
  );
  expect(before).toEqual([{ role: 'start', end: true, open: true }]);
  expect(after).toEqual([
    { role: 'start', end: false },
    undefined,
    { role: 'continue', end: true },
    undefined,
    { role: 'start', end: true },
    { role: 'start', end: true, open: true },
  ]);
});
