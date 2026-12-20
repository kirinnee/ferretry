import { describe, expect, test } from 'bun:test';
import { codexTurnTags } from '../../../daemon/reader/lib/transcript/codex-turns.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

const codex = { harness: 'codex' } as const;
const started = (turnId?: string) => ({ ...codex, role: 'system', kind: 'turn', state: 'started', turnId });
const done = (turnId?: string) => ({ ...codex, role: 'system', kind: 'turn', state: 'completed', turnId });
const aborted = (turnId?: string) => ({ ...codex, role: 'system', kind: 'turn', state: 'aborted', turnId });
const context = (turnId?: string) => ({ ...codex, role: 'system', kind: 'settings', turnId, settings: { model: 'm' } });
const checkpoint = () => ({ ...codex, role: 'system', kind: 'settings', checkpoint: true, settings: { model: 'm' } });
const said = (text = 'x') => ({ ...codex, role: 'assistant', kind: 'message', text });
const call = (id: string) => ({
  ...codex,
  role: 'assistant',
  kind: 'tool-call',
  call: { id, name: 'exec_command', input: {} },
});
const result = (callId: string) => ({
  ...codex,
  role: 'tool',
  kind: 'tool-result',
  result: { callId, content: 'ok', isError: false },
});
const tags = (events: readonly object[]) => codexTurnTags(events as unknown as readonly TranscriptEvent[]);

describe('the turn a Codex record belongs to (codexTurnTags)', () => {
  test('every record after a turn start carries that turn, up to the next marker', () => {
    expect(tags([started('t1'), said(), call('c1'), result('c1'), started('t2'), call('c2')])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't2' },
      { turnId: 't2' },
    ]);
  });

  test('a turn_context (settings) record names the turn too, and a record before any marker names none', () => {
    expect(tags([call('c0'), context('t1'), call('c1')])).toEqual([{}, { turnId: 't1' }, { turnId: 't1' }]);
  });

  test('a settings record that names no turn invalidates the earlier turn and leaves later calls unproved', () => {
    expect(tags([started('t1'), context(), call('c1')])).toEqual([{ turnId: 't1', turnEnded: true }, {}, {}]);
  });

  test('a record after the turn ended, with no new start, belongs to no turn', () => {
    expect(tags([started('t1'), call('c1'), done('t1'), call('c2')])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1' },
      {},
    ]);
  });

  test('a turn that was aborted or completed marks every earlier record of THAT turn as ended, and no other', () => {
    expect(
      tags([started('t1'), done('t1'), started('t2'), call('c2'), aborted('t2'), started('t3'), call('c3')]),
    ).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1' },
      { turnId: 't2', turnEnded: true },
      { turnId: 't2', turnEnded: true },
      { turnId: 't2' },
      { turnId: 't3' },
      { turnId: 't3' },
    ]);
  });

  test('an end marker that names no turn ends the turn in progress', () => {
    expect(tags([started('t1'), call('c1'), aborted()])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1' },
    ]);
  });

  test('a start that names no turn leaves the records after it untagged', () => {
    expect(tags([started('t1'), started(), call('c1')])).toEqual([{ turnId: 't1', turnEnded: true }, {}, {}]);
  });

  test('a repeated context retains the turn id but invalidates earlier calls, including after a same-id restart', () => {
    expect(tags([started('t1'), call('old'), context('t1'), call('new')])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1' },
      { turnId: 't1' },
    ]);
  });

  test('a thread-settings checkpoint is no boundary: it keeps the turn in progress and ends nothing', () => {
    expect(tags([started('t1'), context('t1'), checkpoint(), call('c1')])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1' },
      { turnId: 't1' },
      { turnId: 't1' },
    ]);
  });

  test('a checkpoint that follows a call (a cold resume) ends the turn: it is no proof the old call belongs to a live one', () => {
    expect(tags([started('t1'), context('t1'), call('c1'), checkpoint()])).toEqual([
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      { turnId: 't1', turnEnded: true },
      {},
    ]);
  });

  test('a checkpoint before any turn marker names no turn, and a checkpoint straight after a start (no context) proves nothing and ends the turn', () => {
    expect(tags([checkpoint(), started('t1'), checkpoint(), context(), call('c1')])).toEqual([
      {},
      { turnId: 't1', turnEnded: true },
      {},
      {},
      {},
    ]);
  });

  test('an end marker with no turn at all (a cut window) ends nothing', () => {
    expect(tags([call('c0'), done(), call('c1')])).toEqual([{}, {}, {}]);
  });

  test('a read with no turn marker at all (a Claude transcript) tags nothing', () => {
    const claude = {
      harness: 'claude',
      role: 'assistant',
      kind: 'tool-call',
      call: { id: 'x', name: 'Bash', input: {} },
    };
    expect(tags([claude, said()])).toEqual([{}, {}]);
  });
});
