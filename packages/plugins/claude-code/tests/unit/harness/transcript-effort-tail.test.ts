import { describe, it } from 'bun:test';
import should from 'should';
import { parseTail } from '../../../daemon/lib/harness/transcript.ts';

/** One answer as Claude Code writes it: the level the session stands on is the record's own top-level `effort`. */
const answer = (second: number, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: `2027-01-15T09:00:0${String(second)}.000Z`,
    message: {
      id: `m${String(second)}`,
      model: 'claude-opus-5-6',
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
    },
    ...over,
  });
const levels = (...lines: string[]) =>
  parseTail(`${lines.join('\n')}\n`, false).flatMap(record =>
    record.kind === 'settings' ? [[record.at, record.reasoningEffort]] : [],
  );

describe('the level a Claude Code tail names', () => {
  it('should say it once, and again only when it changed, with the instant of that answer', () => {
    const lines = [
      answer(1, { effort: 'high' }),
      answer(2, { effort: 'high' }),
      answer(3, { effort: 'low' }),
      answer(4, { effort: 'low' }),
    ];

    should(levels(...lines) as unknown).eql([
      ['2027-01-15T09:00:01.000Z', 'high'],
      ['2027-01-15T09:00:03.000Z', 'low'],
    ]);
  });

  it('should add nothing to what the turn is judged by: the answer stays the last record', () => {
    const last = parseTail(`${answer(1, { effort: 'high' })}\n`, false).at(-1);
    should(last).containDeep({ kind: 'message', role: 'assistant' });
  });

  it.each([
    ['a level of one turn only', { perTurnEffort: 'max' }],
    ['a helper’s level', { effort: 'low', isSidechain: true }],
    ['a line the program wrote itself', { effort: 'low', message: { model: '<synthetic>', content: 'limit' } }],
    ['no level', {}],
    ['an empty one', { effort: '' }],
  ])('should not say %s', (_name, over) => {
    should(levels(answer(1, over))).eql([]);
  });
});
