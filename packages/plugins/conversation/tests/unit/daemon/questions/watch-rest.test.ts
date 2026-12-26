import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { Instant } from '@ferretry/std';
import type { Question } from '../../../../contract/index.ts';
import {
  BLIND_EVERY_SWEEPS,
  BURST_MS,
  FULL_LOOK_MS,
  QuestionWatch,
  type QuestionWatchDeps,
  type WatchedFerret,
} from '../../../../daemon/questions/lib/watch.ts';
import { tailWakes, versionKey, type WakeRow } from '../../../../daemon/questions/lib/tail-wake.ts';
import { questionScreen, readOpenForm, type OpenForm } from '../../../../daemon/questions/lib/rendered-form.ts';
import type { TranscriptEvent } from '../../../../daemon/seams/transcript-types.ts';
import { fixtureTexts } from '../../../support/fixtures.ts';

/**
 * A ferret (working or idle) with NO stored question is left alone between its state changes unless a Tail row calls a question tool; a full
 * look is made at least every minute; every other case looks as it always did. The count that matters is the number of
 * transcript reads: one is a full look.
 */
const forms = await fixtureTexts(join(import.meta.dir, '../../../fixtures/question-forms'));
const SINGLE = forms('claude-2.1.281-single-80x24.txt');
const FORM = readOpenForm(questionScreen(SINGLE, SINGLE)) as OpenForm;

const call = (id: string): TranscriptEvent =>
  ({
    kind: 'tool-call',
    timestamp: '2026-11-16T09:59:50.000Z',
    call: {
      id,
      name: 'AskUserQuestion',
      input: {},
      questions: [{ header: FORM.header, question: FORM.question, multiple: FORM.multiple, options: FORM.options }],
    },
  }) as unknown as TranscriptEvent;
const result = (id: string): TranscriptEvent =>
  ({
    kind: 'tool-result',
    timestamp: '2026-11-16T10:00:30.000Z',
    result: { callId: id },
  }) as unknown as TranscriptEvent;
const chatter: TranscriptEvent = {
  kind: 'message',
  timestamp: '2026-11-16T09:59:00.000Z',
  role: 'assistant',
  text: 'working',
} as unknown as TranscriptEvent;

interface Mind {
  events: readonly TranscriptEvent[] | 'unreadable';
  question: Question | undefined;
  /** The Tail's window (memory): rows as the mirror holds them. */
  rows: WakeRow[];
  up: boolean;
  hooked: boolean;
  reads: number;
  panes: number;
  /** The screen cannot be read. */
  paneUnreadable: boolean;
  /** Runs inside the transcript read: a row that lands DURING a look. */
  during: (() => void) | undefined;
}

const row = (seq: number, kind = 'assistant-text', tool?: string): WakeRow => ({
  version: { epoch: 1, seq },
  kind,
  ...(tool === undefined ? {} : { tool: { name: tool } }),
});

function world(ferrets: readonly WatchedFerret[], tail = true) {
  const minds = new Map<string, Mind>();
  for (const { id } of ferrets)
    minds.set(id, {
      events: [chatter],
      question: undefined,
      rows: [row(1)],
      up: true,
      hooked: false,
      reads: 0,
      panes: 0,
      paneUnreadable: false,
      during: undefined,
    });
  const mind = (id: string): Mind => minds.get(id) as Mind;
  let now = 1_000_000;
  const deps: QuestionWatchDeps = {
    roster: async () => ferrets,
    harness: async id => ({
      transcript: { read: async () => [] },
      ...(mind(id).hooked
        ? { askedQuestion: async () => ({ payload: '{}', writtenAt: '2026-11-16T10:00:00.000Z' as Instant }) }
        : {}),
    }),
    current: async id => mind(id).question,
    lastAnswered: async () => undefined,
    write: async () => undefined,
    clear: async (id, toolUseId) => {
      if (mind(id).question?.toolUseId === toolUseId) mind(id).question = undefined;
    },
    asked: async () => undefined,
    answered: async () => undefined,
    transcriptEvents: async id => {
      const m = mind(id);
      m.reads += 1;
      const events = m.events;
      m.during?.();
      m.during = undefined;
      return events;
    },
    paneForm: async id => {
      mind(id).panes += 1;
      return mind(id).paneUnreadable ? 'unreadable' : { ownsPane: false };
    },
    writeProjected: async (id, pending) => {
      const [first] = pending.questions;
      if (first === undefined) return undefined;
      mind(id).question = {
        format: 1,
        toolUseId: pending.toolUseId,
        text: first.question,
        options: [],
        multiple: false,
        askedAt: '2026-11-16T10:00:00.000Z' as Instant,
      } as Question;
      return mind(id).question;
    },
    ...(tail
      ? {
          // The same arithmetic as the feature's wiring: the newest row, and whether a question-tool row came after `since`.
          tail: (id: string, since: string | undefined) => {
            const m = mind(id);
            const newest = m.rows.at(-1);
            const head = newest === undefined ? undefined : versionKey(newest.version);
            return { head, up: m.up, wake: tailWakes(m.rows, since) };
          },
        }
      : {}),
    now: () => now,
  };
  const reads = () => Object.fromEntries([...minds].map(([id, m]) => [id, m.reads]));
  return {
    watch: new QuestionWatch(deps),
    mind,
    reads,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const IDLE: WatchedFerret = { id: 'a', harness: 'claude-code', state: 'idle' };
const IDLE_B: WatchedFerret = { id: 'b', harness: 'claude-code', state: 'idle' };
const WORKING: WatchedFerret = { id: 'w', harness: 'claude-code', state: 'working' };
const CODEX: WatchedFerret = { id: 'x', harness: 'codex', state: 'working' };

describe('the question watch leaves a ferret with nothing stored alone between its state changes', () => {
  it('looks once, then skips every sweep: working or idle, new chatter rows do not wake it', async () => {
    const w = world([IDLE, WORKING]);
    for (let i = 0; i < 10; i += 1) {
      await w.watch.sweep();
      w.mind('a').rows.push(row(10 + i));
      w.mind('w').rows.push(row(10 + i, 'tool-result'));
    }
    expect(w.reads()).toEqual({ a: 1, w: 1 });
  });

  it('looks at once on a state change (an unasked look)', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    await w.watch.look('a');
    expect(w.mind('a').reads).toBe(2);
  });

  it('shows a form that opens on a WORKING ferret at once on the state change, and after a minute if none was told', async () => {
    const told = world([WORKING]);
    await told.watch.sweep();
    told.mind('w').events = [chatter, call('toolu_open')];
    await told.watch.sweep();
    expect(told.mind('w').question).toBeUndefined();
    await told.watch.look('w');
    expect(told.mind('w').question?.toolUseId).toBe('toolu_open');

    const untold = world([WORKING]);
    await untold.watch.sweep();
    untold.mind('w').events = [chatter, call('toolu_open')];
    untold.advance(FULL_LOOK_MS - 1);
    await untold.watch.sweep();
    expect(untold.mind('w').question).toBeUndefined();
    untold.advance(1);
    await untold.watch.sweep();
    expect(untold.mind('w').question?.toolUseId).toBe('toolu_open');
  });

  it('is woken by a row that calls a question tool (Codex Plan mode), and by no other row', async () => {
    const w = world([CODEX]);
    await w.watch.sweep();
    w.mind('x').events = [chatter, call('toolu_open')];
    w.mind('x').rows.push(row(2, 'tool-call', 'shell'), row(3, 'tool-result'), row(4, 'user'));
    await w.watch.sweep();
    expect(w.mind('x').reads).toBe(1);
    w.mind('x').rows.push(row(5, 'tool-call', 'request_user_input'));
    await w.watch.sweep();
    expect(w.mind('x').reads).toBe(2);
    expect(w.mind('x').question?.toolUseId).toBe('toolu_open');
  });

  it('is woken by a question row even when another row follows it within one tick', async () => {
    const w = world([CODEX]);
    await w.watch.sweep();
    w.mind('x').events = [chatter, call('toolu_open')];
    w.mind('x').rows.push(row(2, 'tool-call', 'request_user_input'), row(3, 'tool-result'), row(4, 'assistant-text'));
    await w.watch.sweep();
    expect(w.mind('x').reads).toBe(2);
    expect(w.mind('x').question?.toolUseId).toBe('toolu_open');
  });

  it('keeps looking every sweep for 10 s after a question row, then rests again', async () => {
    const w = world([CODEX]);
    await w.watch.sweep();
    w.mind('x').rows.push(row(2, 'tool-call', 'request_user_input'));
    await w.watch.sweep();
    expect(w.mind('x').reads).toBe(2);
    for (let i = 0; i < 4; i += 1) {
      w.advance(2_000);
      await w.watch.sweep();
    }
    expect(w.mind('x').reads).toBe(6);
    w.advance(BURST_MS);
    await w.watch.sweep();
    await w.watch.sweep();
    expect(w.mind('x').reads).toBe(6);
  });

  it('does not lose a row that arrives DURING a look (the newest row is taken before it)', async () => {
    const w = world([IDLE]);
    w.mind('a').during = () => void w.mind('a').rows.push(row(2, 'tool-call', 'AskUserQuestion'));
    w.mind('a').events = [chatter];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(1);
    // The look read the transcript BEFORE the call was in it; the row came while it ran, so the next sweep looks again.
    w.mind('a').events = [chatter, call('toolu_open')];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
    expect(w.mind('a').question?.toolUseId).toBe('toolu_open');
  });

  it('looks when rows come where the last look saw none', async () => {
    const w = world([IDLE]);
    w.mind('a').rows = [];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(1);
    w.mind('a').events = [chatter, call('toolu_open')];
    w.mind('a').rows = [row(1), row(2, 'tool-call', 'AskUserQuestion')];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
    expect(w.mind('a').question?.toolUseId).toBe('toolu_open');
  });

  it('looks again when the remembered row has slid out of the window', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    w.mind('a').rows = [row(7), row(8)];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
    // One look, no burst: the next sweep rests again.
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
  });

  it('moves the remembered row on at a quiet sweep, so a window that slides under a busy ferret is not a jump', async () => {
    const w = world([WORKING]);
    await w.watch.sweep();
    w.mind('w').rows = [row(1), row(2)];
    await w.watch.sweep();
    // The first row slides out of the window; the one the sweep last saw is still in it.
    w.mind('w').rows = [row(2), row(3)];
    await w.watch.sweep();
    expect(w.mind('w').reads).toBe(1);
  });

  it('looks again when its window was rebuilt (the remembered row is gone)', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    w.mind('a').rows = [{ ...row(1), version: { epoch: 2, seq: 1 } }];
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
  });

  it('finds a question nobody announced once a minute has passed, even if the Tail stands still', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    w.mind('a').events = [chatter, call('toolu_open')];
    w.advance(FULL_LOOK_MS - 1);
    await w.watch.sweep();
    expect(w.mind('a').question).toBeUndefined();
    w.advance(1);
    await w.watch.sweep();
    expect(w.mind('a').question?.toolUseId).toBe('toolu_open');
  });

  it('goes on looking when the Tail host is down (less often), and finds the question', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    w.mind('a').up = false;
    w.mind('a').events = [chatter, call('toolu_open')];
    for (let i = 1; i < BLIND_EVERY_SWEEPS; i += 1) await w.watch.sweep();
    expect(w.mind('a').question).toBeUndefined();
    await w.watch.sweep();
    expect(w.mind('a').question?.toolUseId).toBe('toolu_open');
  });

  it('looks every time when there is no Tail dependency at all', async () => {
    const w = world([IDLE], false);
    for (let i = 0; i < 4; i += 1) await w.watch.sweep();
    expect(w.mind('a').reads).toBe(4);
  });

  it('still retires the stored question of an idle ferret when it is answered', async () => {
    const w = world([IDLE]);
    w.mind('a').events = [chatter, call('toolu_open')];
    await w.watch.sweep();
    expect(w.mind('a').question?.toolUseId).toBe('toolu_open');
    // A stored question is never skipped: every sweep reads.
    await w.watch.sweep();
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(3);
    w.mind('a').events = [chatter, call('toolu_open'), result('toolu_open')];
    await w.watch.sweep();
    expect(w.mind('a').question).toBeUndefined();
  });

  it('forgets the rest with the ferret (a stop or a revive)', async () => {
    const w = world([IDLE]);
    await w.watch.sweep();
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(1);
    w.watch.forget('a');
    await w.watch.sweep();
    expect(w.mind('a').reads).toBe(2);
  });

  it('does not share the memory between two ferrets', async () => {
    const w = world([IDLE, IDLE_B]);
    await w.watch.sweep();
    w.mind('b').rows.push(row(2, 'tool-call', 'AskUserQuestion'));
    await w.watch.sweep();
    // The question row opened b's 10 s burst; once it is over, b rests again and a never moved.
    w.advance(BURST_MS);
    await w.watch.sweep();
    await w.watch.sweep();
    expect(w.reads()).toEqual({ a: 1, b: 2 });
  });

  it('reads the transcript once per look of a working ferret', async () => {
    const w = world([WORKING]);
    await w.watch.look('w', 'claude-code', true);
    await w.watch.look('w', 'claude-code', true);
    expect(w.mind('w').reads).toBe(2);
    expect(w.mind('w').panes).toBe(2);
  });

  it('never skips a ferret whose last look did not end well', async () => {
    const w = world([IDLE]);
    w.mind('a').events = 'unreadable';
    for (let i = 0; i < 3; i += 1) await w.watch.sweep();
    expect(w.mind('a').reads).toBe(3);
  });

  it('never skips a working ferret whose screen could not be read', async () => {
    const w = world([WORKING]);
    w.mind('w').paneUnreadable = true;
    for (let i = 0; i < 3; i += 1) await w.watch.sweep();
    expect(w.mind('w').reads).toBe(3);
  });

  it('never skips a ferret whose question-asked.json is there', async () => {
    const w = world([IDLE]);
    w.mind('a').hooked = true;
    for (let i = 0; i < 3; i += 1) await w.watch.sweep();
    expect(w.mind('a').reads).toBe(3);
  });

  it('counts: 20 idle ferrets, 10 sweeps, nothing moved = at most 20 full reads', async () => {
    const ferrets = Array.from(
      { length: 20 },
      (_, i): WatchedFerret => ({ id: `f${i}`, harness: 'claude-code', state: 'idle' }),
    );
    const w = world(ferrets);
    for (let i = 0; i < 10; i += 1) await w.watch.sweep();
    const total = Object.values(w.reads()).reduce((sum, n) => sum + n, 0);
    expect(total).toBeLessThanOrEqual(20);
  });
});
