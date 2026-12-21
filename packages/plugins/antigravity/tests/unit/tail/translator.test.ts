import { describe, expect, it } from 'bun:test';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { decodeCursor, encodeCursor } from '../../../tail/lib/cursor.ts';
import { AT, checked, eventsOf, look, protocol, translator } from './support.ts';

const ops = (out: TranslatorOutput, name: string) => out.registers.filter(op => op.register === name);
const turnState = (out: TranslatorOutput) => {
  const op = out.registers.find(register => register.register === 'turn');
  return op?.register === 'turn' ? op.value.state : undefined;
};

describe('the Antigravity translator, protocol source', () => {
  it('turns a plain turn into a turn start, the person, the reply, a turn end, one proof and the usage', () => {
    const out = protocol(checked(eventsOf('plain-turn')));
    expect<unknown>(out.records).toEqual([
      {
        recordId: 'agy:turn:run-1:3:start',
        kind: 'turn',
        text: 'start',
        turnId: 'run-1:3',
        at: '2026-12-20T09:00:04.000Z',
      },
      {
        recordId: 'agy:prompt:run-1:3',
        kind: 'user',
        text: 'Reply with exactly: ok',
        turnId: 'run-1:3',
        at: '2026-12-20T09:00:04.000Z',
      },
      {
        recordId: 'agy:msg:run-1:3:step-1',
        kind: 'assistant-text',
        text: 'ok',
        turnId: 'run-1:3',
        at: '2026-12-20T09:00:09.000Z',
      },
      {
        recordId: 'agy:turn:run-1:3:end',
        kind: 'turn',
        text: 'end',
        turnId: 'run-1:3',
        at: '2026-12-20T09:00:09.000Z',
      },
    ]);
    expect<unknown>(out.proofs).toEqual([{ key: 'run-1:3', recordId: 'agy:prompt:run-1:3', via: 'protocol-echo' }]);
    expect<unknown>(out.registers).toEqual([
      { register: 'turn', value: { state: 'idle', turnId: 'run-1:3', since: '2026-12-20T09:00:09.000Z' } },
      { register: 'partial', value: null },
      { register: 'usage', value: { inputTokens: 812, outputTokens: 2, at: '2026-12-20T09:00:09.000Z' } },
    ]);
    expect<unknown>([out.gaps, out.consumed, decodeCursor(out.cursor)]).toEqual([[], 5, {}]);
  });

  it('shows the reply being written as a partial register, with the whole text so far, and no record yet', () => {
    const events = checked(eventsOf('plain-turn')).slice(0, 3);
    const out = protocol(events);
    expect<unknown>(out.records.map(record => record.kind)).toEqual(['turn', 'user']);
    expect<unknown>(ops(out, 'partial')).toEqual([
      { register: 'partial', value: { recordId: 'agy:msg:run-1:3:step-1', text: 'ok' } },
    ]);
    expect(turnState(out)).toBe('working');
    expect<unknown>(decodeCursor(out.cursor)).toEqual({ turn: 'run-1:3' });
  });

  it('attributes later events to the turn the cursor names, so a batch may begin mid-turn', () => {
    const events = checked(eventsOf('tool-turn'));
    const first = protocol(events.slice(0, 1));
    const rest = protocol(events.slice(1), first.cursor);
    expect<unknown>(rest.records.map(record => [record.recordId, record.kind, record.turnId])).toEqual([
      ['agy:msg:run-1:7:step-1', 'assistant-text', 'run-1:7'],
      ['agy:tool:run-1:7:call-1', 'tool-call', 'run-1:7'],
      ['agy:tool:run-1:7:call-1:result', 'tool-result', 'run-1:7'],
      ['agy:msg:run-1:7:step-2', 'assistant-text', 'run-1:7'],
      ['agy:turn:run-1:7:end', 'turn', 'run-1:7'],
    ]);
    expect<unknown>(rest.records[1]).toMatchObject({ tool: { name: 'ls', id: 'run-1:7:call-1' }, text: 'ls' });
    expect<unknown>(rest.records[2]).toMatchObject({
      tool: { name: 'ls', id: 'run-1:7:call-1' },
      text: 'a.txt\nb.txt',
    });
    expect(rest.proofs).toEqual([]);
    expect(ops(rest, 'usage')).toEqual([]);
    expect(rest.consumed).toBe(events.length - 1);
  });

  it('names a tool that never said its name, and a result with no body, without a text', () => {
    const out = protocol([
      { t: 'tool', toolId: 'x', phase: 'call', at: AT },
      { t: 'tool', toolId: 'x', phase: 'result', at: AT },
    ]);
    expect<unknown>(out.records).toEqual([
      { recordId: 'agy:tool:x', kind: 'tool-call', tool: { name: 'tool', id: 'x' }, at: AT },
      { recordId: 'agy:tool:x:result', kind: 'tool-result', tool: { name: 'tool', id: 'x' }, at: AT },
    ]);
  });

  it('holds a permission request as an approval and waiting_approval until it is answered', () => {
    const events = checked(eventsOf('permission-turn'));
    const asked = protocol(events.slice(0, 4));
    expect<unknown>(ops(asked, 'approvals')).toEqual([
      {
        register: 'approvals',
        upsert: {
          id: 'run-1:ask:0',
          kind: 'permission',
          summary: 'Create notes.md',
          options: ['accept', 'accept-session', 'decline'],
        },
      },
    ]);
    expect<unknown>(ops(asked, 'turn')).toEqual([
      { register: 'turn', value: { state: 'waiting_approval', turnId: 'run-1:9', since: '2026-12-20T09:00:02.000Z' } },
    ]);
    const answered = protocol(events.slice(4), asked.cursor);
    expect<unknown>(ops(answered, 'approvals')).toEqual([{ register: 'approvals', remove: 'run-1:ask:0' }]);
    expect(turnState(answered)).toBe('idle');
    expect<unknown>(answered.records.find(record => record.kind === 'tool-result')).toMatchObject({
      text: '{"error":"disk full"}',
    });
  });

  it('says working again after an answer, and gives an unnamed request a summary', () => {
    const out = protocol([
      { t: 'asked', askId: 'a', toolId: 't', options: ['reject_once', 'reject_always'], at: AT },
      { t: 'answered', askId: 'a', open: 0, at: AT },
    ]);
    expect<unknown>(out.registers).toEqual([
      {
        register: 'approvals',
        upsert: { id: 'a', kind: 'permission', summary: 'agy asks for permission', options: ['decline'] },
      },
      { register: 'approvals', remove: 'a' },
      { register: 'turn', value: { state: 'working', since: AT } },
    ]);
  });

  it('reports a cancelled turn as stopped and aborted, and a usage-less end with no usage register', () => {
    const out = protocol(checked(eventsOf('cancelled-turn')));
    expect(turnState(out)).toBe('stopped');
    expect<unknown>(out.records.at(-1)).toMatchObject({ recordId: 'agy:turn:run-1:11:end', text: 'aborted' });
    expect(ops(out, 'usage')).toEqual([]);
  });

  it('keeps the same record ids when the same events are read again, so a replay adds no row', () => {
    const events = checked(eventsOf('tool-turn'));
    const ids = (out: TranslatorOutput) => out.records.map(record => record.recordId);
    expect(ids(protocol(events))).toEqual(ids(protocol(events)));
    expect(new Set(ids(protocol(events))).size).toBe(ids(protocol(events)).length);
  });

  it('takes nothing for an empty batch and keeps the cursor it was given', () => {
    const cursor = encodeCursor({ turn: 'run-1:3' });
    expect<unknown>(protocol([], cursor)).toEqual({
      records: [],
      registers: [],
      proofs: [],
      gaps: [],
      cursor,
      consumed: 0,
    });
  });

  it('starts with no turn for a cursor it did not write', () => {
    for (const bad of ['', 'not json', '{"v":2,"t":null}', '{"v":1,"t":""}', '{"v":1}']) {
      expect(protocol([], bad).cursor).toBe(encodeCursor({}));
    }
    expect(decodeCursor(undefined)).toBeUndefined();
  });
});

describe('the Antigravity translator, pane and transcript sources', () => {
  const asking = (question: string) => ['  ╭──────', `  ${question}`, '  > 1. Yes', '    2. No'].join('\n');

  it('reads agy parked on a question panel, whichever of its questions it is', () => {
    for (const question of [
      'Accept this file edit?',
      'Allow creation of this file?',
      'Run this command? (y/n)',
      'Proceed [y/n]',
    ]) {
      const out = look(asking(question));
      expect<unknown>([out.registers, out.consumed, out.cursor]).toEqual([
        [{ register: 'turn', value: { state: 'waiting_approval', since: AT } }],
        1,
        'pane:asking',
      ]);
      expect<unknown>([out.records, out.proofs, out.gaps]).toEqual([[], [], []]);
    }
    expect(look(asking('Accept this file edit?').replaceAll('\n', '\r\n')).consumed).toBe(1);
  });

  it('says nothing of an ordinary screen, keeps the cursor it was given, and ignores a question far up the scrollback', () => {
    const idle = ['────────', '> ', '────────', '  ? for shortcuts'].join('\n');
    expect<unknown>([look(idle).registers, look(idle).consumed, look(idle, 'kept').cursor]).toEqual([[], 0, 'kept']);
    const stale = [asking('Accept this file edit?'), ...Array.from({ length: 45 }, (_, index) => `line ${index}`)].join(
      '\n',
    );
    expect(look(stale).registers).toEqual([]);
  });

  it('reads no transcript: agy has none it can read, so nothing is consumed', () => {
    const out = translator.translate({
      input: { source: 'transcript', bytes: new TextEncoder().encode('{"x":1}\n'), from: 0, file: '/x' },
      cursor: undefined,
    });
    expect<unknown>(out).toEqual({ records: [], registers: [], proofs: [], gaps: [], cursor: '', consumed: 0 });
    const kept = translator.translate({
      input: { source: 'transcript', bytes: new Uint8Array(), from: 0, file: '/x' },
      cursor: 'k',
    });
    expect(kept.cursor).toBe('k');
  });

  it('is the harness it says it is', () => {
    expect(translator.harness).toBe('antigravity');
  });
});

describe('the Antigravity tail half', () => {
  it('passes on only the counts the usage register names, whichever of them agy gave', () => {
    const ended = (usage: Record<string, number>) =>
      protocol([{ t: 'prompt-ended', requestId: '1', stopReason: 'end_turn', usage, at: AT }]);
    expect<unknown>(ops(ended({ inputTokens: 5, totalTokens: 9 }), 'usage')).toEqual([
      { register: 'usage', value: { inputTokens: 5, at: AT } },
    ]);
    expect<unknown>(ops(ended({ outputTokens: 7 }), 'usage')).toEqual([
      { register: 'usage', value: { outputTokens: 7, at: AT } },
    ]);
    expect<unknown>(ops(ended({}), 'usage')).toEqual([{ register: 'usage', value: { at: AT } }]);
  });

  it('is the translator the plugin hands the Tail host', async () => {
    const { antigravityTailImplementation } = await import('../../../tail/index.ts');
    expect<unknown>([antigravityTailImplementation.half, antigravityTailImplementation.plugin]).toEqual([
      'tail',
      'antigravity',
    ]);
    expect(antigravityTailImplementation.translator?.harness).toBe('antigravity');
  });
});

describe('the Antigravity tail: a turn that stopped with an error says so', () => {
  const ended = (stopReason: string) => protocol([{ t: 'prompt-ended', requestId: '7', stopReason, at: AT }]);

  it('is an error record of the turn, beside its end, and the turn is idle', () => {
    const out = ended('error');
    expect<unknown>(out.records.map(record => [record.recordId, record.kind, record.text])).toEqual([
      ['agy:turn:7:end', 'turn', 'end'],
      ['agy:turn:7:error', 'error', 'The agent stopped with an error.'],
    ]);
    expect<unknown>(out.records[1]).toMatchObject({ turnId: '7', at: AT });
    expect<unknown>(ops(out, 'turn')).toEqual([{ register: 'turn', value: { state: 'idle', turnId: '7', since: AT } }]);
  });

  it('a turn that ended any other way has no error record', () => {
    expect<unknown>(ended('end_turn').records.map(record => record.kind)).toEqual(['turn']);
    expect<unknown>(ended('cancelled').records.map(record => record.kind)).toEqual(['turn']);
  });
});

describe('the Antigravity tail: a send proof comes with its record', () => {
  it('the prompt leaving gives its proof (keyed by the request id) beside the user record in the same batch', () => {
    const out = protocol([{ t: 'prompt-sent', requestId: '5', text: 'hello', at: AT }]);
    expect<unknown>(out.proofs).toEqual([{ key: '5', recordId: 'agy:prompt:5', via: 'protocol-echo' }]);
    expect(out.records.some(record => record.recordId === 'agy:prompt:5')).toBe(true);
  });
});
