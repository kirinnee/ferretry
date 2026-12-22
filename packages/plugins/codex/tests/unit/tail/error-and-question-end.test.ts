import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { CodexTranscriptParser } from '../../../daemon/lib/transcript/codex.ts';
import { AT, bytesOf, event, fixtureBytes, pane, read, translator } from './support.ts';

const errors = (out: TranslatorOutput) => out.records.filter(record => record.kind === 'error');

describe('Codex rollout: the harness’s own errors are records', () => {
  it('an error event and a stream error carry their words, keyed by where they sit in the file, and leave the turn alone', () => {
    for (const kind of ['error', 'stream_error']) {
      const out = read(bytesOf(event(kind, { message: 'Reconnecting… 2/5', codex_error_info: 'other' })));
      expect<unknown>(errors(out).map(record => [record.kind, record.text, record.at])).toEqual([
        ['error', 'Reconnecting… 2/5', AT],
      ]);
      expect(errors(out)[0]?.recordId).toMatch(/^codex:/u);
      expect<unknown>(out.registers).toEqual([]);
    }
  });

  it('a top-level error line, and one whose words are in a nested error, are records too', () => {
    expect<unknown>(
      errors(read(bytesOf({ type: 'error', message: 'broke', timestamp: AT }))).map(record => record.text),
    ).toEqual(['broke']);
    expect<unknown>(
      errors(read(bytesOf(event('error', { error: { message: 'nested words' } })))).map(record => record.text),
    ).toEqual(['nested words']);
  });

  it('an error with no words is no record', () => {
    expect<unknown>(errors(read(bytesOf(event('error', { code: 'x' }))))).toEqual([]);
  });

  it('a turn that completed with a failure (the login is out of quota) says so, and the turn is idle', () => {
    const out = read(
      bytesOf(
        event('task_started', { turn_id: 'turn-1' }),
        event('task_complete', {
          turn_id: 'turn-1',
          error: { message: 'You hit your usage limit', codex_error_info: 'usage_limit_exceeded' },
        }),
      ),
    );
    expect<unknown>(errors(out).map(record => [record.recordId, record.text])).toEqual([
      ['turn-1:error', 'You hit your usage limit'],
    ]);
    expect<unknown>(out.registers).toEqual([
      { register: 'turn', value: { state: 'idle', since: AT, turnId: 'turn-1' } },
    ]);
  });

  it('a turn that completed without a failure, and an abort that gives no reason, have no error record', () => {
    expect<unknown>(
      errors(read(bytesOf(event('task_started', { turn_id: 't' }), event('task_complete', { turn_id: 't' })))),
    ).toEqual([]);
    expect<unknown>(errors(read(bytesOf(event('turn_aborted', { turn_id: 't' }))))).toEqual([]);
  });

  it('an aborted turn that says why carries the words', () => {
    const out = read(bytesOf(event('turn_aborted', { turn_id: 't', message: 'interrupted by the harness' })));
    expect<unknown>(errors(out).map(record => [record.recordId, record.text])).toEqual([
      ['t:error', 'interrupted by the harness'],
    ]);
  });
});

describe('Codex pane: a question ends at the first look without it', () => {
  const look = (text: string, cursor?: string): TranslatorOutput =>
    translator.translate({ input: { source: 'pane', look: text, at: AT }, cursor });
  const asking = pane('codex-0.164.0-shell.txt');

  it('remembers that the last look asked, and the next look without it says the turn went on', () => {
    const asked = look(asking);
    expect(asked.cursor).toBe('pane:asking');
    const answered = look('› \n• Running the command', asked.cursor);
    expect<unknown>(answered.registers).toEqual([{ register: 'turn', value: { state: 'working', since: AT } }]);
    expect<unknown>([answered.cursor, answered.consumed]).toEqual(['pane', 1]);
    expect<unknown>(look('› \n• Still running', answered.cursor).registers).toEqual([]);
  });

  it('a look that still asks keeps the memory, and a screen that says nothing keeps the cursor it was given', () => {
    expect(look(asking, 'pane:asking').cursor).toBe('pane:asking');
    expect(look('plain', 'kept').cursor).toBe('kept');
    expect(look('plain').cursor).toBe('pane');
  });
});

describe('Codex rollout: the tail says what the chat reader says of a failed turn', () => {
  for (const version of ['0.145.0', '0.170.0']) {
    it(`the failed turn of Codex ${version}: the same words`, () => {
      const text = new TextDecoder().decode(fixtureBytes(version, 'failed-turn'));
      const parser = new CodexTranscriptParser();
      const today = text
        .split('\n')
        .filter(one => one !== '')
        .flatMap(
          (one, index) =>
            parser.parseRecord(JSON.parse(one) as unknown, { source: 'rollout.jsonl', line: index + 1 }).events,
        )
        .flatMap(event => (event.kind === 'error' ? [event.error.message] : []));
      expect<unknown>(errors(read(fixtureBytes(version, 'failed-turn'))).map(record => record.text)).toEqual(today);
    });
  }
});
