import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { bytesOf, line, pane, read, translator } from './support.ts';

const AT = '2026-12-02T09:30:00.000Z';
const system = (extra: Record<string, unknown>) => line('system', { uuid: 'sys-1', ...extra });

describe('Claude transcript: the harness’s own errors are records', () => {
  it('an api_error line becomes an error record with the harness words, keyed by the line uuid, and the turn is untouched', () => {
    const out = read(
      bytesOf(
        system({
          subtype: 'api_error',
          error: { message: 'Rate limit reached for this plan', type: 'rate_limit_error' },
        }),
      ),
    );
    expect<unknown>(out.records).toEqual([
      { recordId: 'sys-1', kind: 'error', text: 'Rate limit reached for this plan', at: '2026-12-02T09:00:00.000Z' },
    ]);
    expect<unknown>(out.registers).toEqual([]);
  });

  it('an error line may carry its words as a plain string, in `error`, `message` or `content`', () => {
    for (const field of ['error', 'message', 'content']) {
      const out = read(bytesOf(system({ subtype: 'error', [field]: 'The API is overloaded' })));
      expect<unknown>(out.records.map(record => [record.kind, record.text])).toEqual([
        ['error', 'The API is overloaded'],
      ]);
    }
  });

  it('an error line with no words is no record, and the same line read again has the same id', () => {
    expect<unknown>(read(bytesOf(system({ subtype: 'api_error' }))).records).toEqual([]);
    expect<unknown>(read(bytesOf(system({ subtype: 'api_error', error: { code: 'x' } }))).records).toEqual([]);
    const once = read(bytesOf(system({ subtype: 'error', error: 'boom' }))).records[0]?.recordId;
    expect(read(bytesOf(system({ subtype: 'error', error: 'boom' }))).records[0]?.recordId).toBe(once);
  });

  it('a line without a uuid is keyed by where it begins in the file', () => {
    const out = read(bytesOf({ type: 'system', subtype: 'error', error: 'boom', timestamp: AT }), { from: 100 });
    expect<unknown>(out.records[0]).toMatchObject({ recordId: 'claude:100', kind: 'error', text: 'boom' });
  });

  it('other system lines are still nothing', () => {
    expect<unknown>(read(bytesOf(system({ subtype: 'informational', content: 'hello' }))).records).toEqual([]);
  });
});

describe('Claude pane: a question ends at the first look without it', () => {
  const look = (text: string, cursor?: string): TranslatorOutput =>
    translator.translate({ input: { source: 'pane', look: text, at: AT as never }, cursor });
  const asking = pane('permission-prompts/claude-2.1.281-bash.txt');

  it('remembers that the last look asked, and the next look that does not says the turn went on', () => {
    const asked = look(asking);
    expect(asked.cursor).toBe('pane:asking');

    const answered = look('❯ \nrunning the command…', asked.cursor);
    expect<unknown>(answered.registers).toEqual([{ register: 'turn', value: { state: 'working', since: AT } }]);
    expect<unknown>([answered.cursor, answered.consumed]).toEqual(['pane', 1]);

    // and the look after that says nothing again
    expect<unknown>(look('❯ \nstill running', answered.cursor).registers).toEqual([]);
  });

  it('a look that still asks says so again, and keeps the memory', () => {
    const again = look(asking, 'pane:asking');
    expect<unknown>(again.registers).toEqual([{ register: 'turn', value: { state: 'waiting_approval', since: AT } }]);
    expect(again.cursor).toBe('pane:asking');
  });

  it('compacting does not remember a question, and a screen that says nothing keeps the cursor it was given', () => {
    const compacting = look(pane('compaction/claude-2.1.28x-compacting-progress.txt'), 'pane:asking');
    expect<unknown>(compacting.registers).toEqual([{ register: 'turn', value: { state: 'compacting', since: AT } }]);
    expect(compacting.cursor).toBe('pane');
    expect(look('plain', 'kept').cursor).toBe('kept');
  });
});
