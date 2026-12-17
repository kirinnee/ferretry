import { describe, expect, test } from 'bun:test';
import { type CodexEvent, parseServerMessage } from '../../daemon/lib/app-server/events.ts';
import {
  type CodexThreadView,
  type CodexView,
  emptyView,
  isBusy,
  isIdle,
  MAX_DRAFT_CHARS,
  MAX_GAPS,
  openDraft,
  phaseOf,
  reduce,
  reduceAll,
  threadView,
} from '../../daemon/lib/app-server/view.ts';
import { fixtureLines } from '../support/app-server-fixtures.ts';

const T = 'thread-1';
const U = 'turn-1';

/** The events of a recording, in order (replies and ignored lines are not events). */
const recorded = (name: 'stream' | 'interrupt' | 'approval-decline'): CodexEvent[] =>
  fixtureLines(name)
    .map(parseServerMessage)
    .filter(
      (message): message is CodexEvent =>
        message.type !== 'ignored' &&
        message.type !== 'wire-error' &&
        message.type !== 'reply' &&
        message.type !== 'rpc-error',
    );

const thread = (view: CodexView, id = T): CodexThreadView => {
  const found = threadView(view, id);
  if (found === undefined) throw new Error(`no thread ${id}`);
  return found;
};

const started = (itemId = 'm1', turnId = U, text?: string): CodexEvent => ({
  type: 'item-started',
  threadId: T,
  turnId,
  itemId,
  itemType: 'agentMessage',
  ...(text === undefined ? {} : { text }),
});
const delta = (d: string, itemId = 'm1', turnId = U): CodexEvent => ({
  type: 'agent-delta',
  threadId: T,
  turnId,
  itemId,
  delta: d,
});
const done = (itemId = 'm1', text = 'whole', turnId = U): CodexEvent => ({
  type: 'item-completed',
  threadId: T,
  turnId,
  itemId,
  itemType: 'agentMessage',
  text,
});
const status = (
  s: 'idle' | 'active' | 'notLoaded' | 'systemError',
  flags: ('waitingOnApproval' | 'waitingOnUserInput')[] = [],
): CodexEvent => ({ type: 'thread-status', threadId: T, status: s, flags });
const turnStarted = (turnId = U): CodexEvent => ({ type: 'turn-started', threadId: T, turnId });
const turnDone = (
  s: 'completed' | 'interrupted' | 'failed' | 'inProgress' = 'completed',
  turnId = U,
  error?: string,
): CodexEvent => ({
  type: 'turn-completed',
  threadId: T,
  turnId,
  status: s,
  ...(error === undefined ? {} : { error }),
});
const ask = (rpcId: string | number, turnId = U, summary = 'run it'): CodexEvent => ({
  type: 'approval-requested',
  threadId: T,
  turnId,
  itemId: 'call',
  rpcId,
  approval: 'command',
  summary,
});

describe('replaying what the pinned server wrote', () => {
  test('a streamed reply: the draft grows delta by delta, ends whole on item/completed, and the thread ends idle', () => {
    let view = emptyView;
    const seen: string[] = [];
    for (const event of recorded('stream')) {
      view = reduce(view, event);
      const t = event.threadId === null ? undefined : threadView(view, event.threadId);
      if (t !== undefined && openDraft(t) !== undefined) seen.push(openDraft(t)?.text ?? '');
    }
    expect(seen.at(0)).toBe('');
    expect(seen.at(-1)).toBe('The quick brown fox jumps over the lazy dog');
    expect(new Set(seen).size).toBe(10);
    const t = [...view.threads.values()][0] as CodexThreadView;
    expect(t.drafts).toEqual([]);
    expect(t.lastEnded).toMatchObject({
      reason: 'completed',
      itemId: 'msg_fix1',
      text: 'The quick brown fox jumps over the lazy dog',
    });
    expect(t.lastEnded?.id).toBe(`${t.threadId}:msg_fix1`);
    expect(isIdle(t)).toBe(true);
    expect(phaseOf(t)).toBe('idle');
    expect(t.lastTurn).toMatchObject({ status: 'completed' });
    expect(t.usage).toMatchObject({ total: { total: 20 + 9 } });
    expect(t.missedDeltas).toBe(0);
  });

  test('an interrupted turn ends its open draft with what was heard and reads as interrupted', () => {
    const view = reduceAll(emptyView, recorded('interrupt'));
    const t = [...view.threads.values()][0] as CodexThreadView;
    expect(t.drafts).toEqual([]);
    expect(t.lastEnded?.reason).toBe('turn-ended');
    expect(t.lastEnded?.text.length).toBeGreaterThan(0);
    expect(t.activeTurnId).toBeUndefined();
    expect(phaseOf(t)).toBe('interrupted');
    expect(isIdle(t)).toBe(true);
  });

  test('an approval is held from the request until the server resolves it, and the phase says so meanwhile', () => {
    let view = emptyView;
    const phases: string[] = [];
    const held: number[] = [];
    for (const event of recorded('approval-decline')) {
      view = reduce(view, event);
      if (event.threadId !== null) {
        const t = thread(view, event.threadId);
        phases.push(phaseOf(t));
        held.push(t.approvals.length);
      }
    }
    expect(phases).toContain('waiting_approval');
    expect(Math.max(...held)).toBe(1);
    expect(held.at(-1)).toBe(0);
    expect(phases.at(-1)).toBe('idle');
  });
});

describe('the turn state the send rules read', () => {
  test('a thread nobody has spoken for is not idle, and nothing is invented', () => {
    expect(threadView(emptyView, T)).toBeUndefined();
    const t = thread(reduce(emptyView, { type: 'thread-started', threadId: T }));
    expect(t.status).toBe('unknown');
    expect(isIdle(t)).toBe(false);
    expect(isBusy(t)).toBe(false);
  });

  test('idle only when the server said idle and no turn is running; the active turn id is the one from turn/started', () => {
    let view = reduceAll(emptyView, [status('idle')]);
    expect(isIdle(thread(view))).toBe(true);
    view = reduceAll(view, [turnStarted('t9'), status('active')]);
    expect(thread(view).activeTurnId).toBe('t9');
    expect(isIdle(thread(view))).toBe(false);
    expect(isBusy(thread(view))).toBe(true);
    // The server writes idle just BEFORE turn/completed: still busy until the turn really ends.
    view = reduce(view, status('idle'));
    expect(isIdle(thread(view))).toBe(false);
    expect(isBusy(thread(view))).toBe(true);
    view = reduce(view, turnDone('completed', 't9'));
    expect(isIdle(thread(view))).toBe(true);
    expect(isBusy(thread(view))).toBe(false);
  });

  test('notLoaded and systemError are neither idle nor busy', () => {
    for (const s of ['notLoaded', 'systemError'] as const) {
      const t = thread(reduce(emptyView, status(s)));
      expect(isIdle(t)).toBe(false);
      expect(isBusy(t)).toBe(false);
    }
  });

  test('the phase table', () => {
    const phase = (...events: CodexEvent[]) => phaseOf(thread(reduceAll(emptyView, events)));
    expect(phase(status('active'))).toBe('working');
    expect(phase(status('active', ['waitingOnApproval']))).toBe('waiting_approval');
    expect(phase(status('active', ['waitingOnUserInput']))).toBe('waiting_input');
    expect(phase(status('active', ['waitingOnUserInput', 'waitingOnApproval']))).toBe('waiting_approval');
    expect(phase(turnStarted(), status('idle'))).toBe('working');
    expect(phase(status('systemError'))).toBe('failed');
    expect(phase(turnStarted(), turnDone('failed', U, 'boom'), status('idle'))).toBe('failed');
    expect(phase(turnStarted(), turnDone('interrupted'), status('idle'))).toBe('interrupted');
    expect(phase(turnStarted(), turnDone('completed'), status('idle'))).toBe('idle');
    expect(phase(status('idle'))).toBe('idle');
  });

  test('a turn that ended with an error keeps it; a turn reported still in progress is not "last turn"', () => {
    const failed = thread(reduceAll(emptyView, [turnStarted(), turnDone('failed', U, 'boom')]));
    expect(failed.lastTurn).toEqual({ turnId: U, status: 'failed', error: 'boom' });
    const open = thread(reduceAll(emptyView, [turnStarted(), turnDone('inProgress')]));
    expect(open.lastTurn).toBeUndefined();
  });

  test('an OLDER turn finishing does not clear the running one', () => {
    const view = reduceAll(emptyView, [turnStarted('new'), turnDone('completed', 'old')]);
    expect(thread(view).activeTurnId).toBe('new');
    expect(thread(view).lastTurn?.turnId).toBe('old');
  });

  test('a snapshot restates status, flags and the active turn (and can say there is none)', () => {
    let view = reduceAll(emptyView, [turnStarted('t1'), status('active')]);
    view = reduce(view, { type: 'thread-snapshot', threadId: T, status: 'idle', flags: [] });
    expect(thread(view).activeTurnId).toBeUndefined();
    expect(isIdle(thread(view))).toBe(true);
    view = reduce(view, {
      type: 'thread-snapshot',
      threadId: T,
      status: 'active',
      flags: ['waitingOnApproval'],
      activeTurnId: 't2',
    });
    expect(thread(view)).toMatchObject({ status: 'active', flags: ['waitingOnApproval'], activeTurnId: 't2' });
  });

  test('turn errors are kept', () => {
    const view = reduce(emptyView, {
      type: 'turn-error',
      threadId: T,
      turnId: U,
      message: 'overloaded',
      willRetry: true,
    });
    expect(thread(view).lastError).toEqual({ turnId: U, message: 'overloaded', willRetry: true });
  });

  test('a change of the next-turn queue is counted per thread (what is in it is for thread/queue/list)', () => {
    let view = reduceAll(emptyView, [
      { type: 'queue-changed', threadId: T },
      { type: 'queue-changed', threadId: T },
      { type: 'queue-changed', threadId: 'side' },
    ]);
    expect(thread(view).queueChanges).toBe(2);
    expect(thread(view, 'side').queueChanges).toBe(1);
    view = reduce(view, { type: 'reconnected', threadId: T });
    expect(thread(view).queueChanges).toBe(2);
  });

  test('token usage is kept per thread', () => {
    const counts = { total: 3, input: 2, cachedInput: 0, output: 1, reasoningOutput: 0 };
    const view = reduce(emptyView, {
      type: 'token-usage',
      threadId: T,
      turnId: U,
      total: counts,
      last: counts,
      contextWindow: 100,
    });
    expect(thread(view).usage).toEqual({ turnId: U, total: counts, last: counts, contextWindow: 100 });
  });
});

describe('drafts', () => {
  test('one draft per agent message, with an id stable per item and per thread', () => {
    const view = reduceAll(emptyView, [started('a'), started('b'), delta('x', 'a'), delta('y', 'b'), delta('z', 'a')]);
    expect(thread(view).drafts.map(d => [d.id, d.text])).toEqual([
      [`${T}:a`, 'xz'],
      [`${T}:b`, 'y'],
    ]);
    expect(openDraft(thread(view))?.itemId).toBe('b');
    const other = reduce(view, {
      type: 'item-started',
      threadId: 'thread-2',
      turnId: U,
      itemId: 'a',
      itemType: 'agentMessage',
    });
    expect(thread(other, 'thread-2').drafts[0]?.id).toBe('thread-2:a');
  });

  test('an item that is not an agent message drafts nothing, and starting twice is the same draft', () => {
    const tool: CodexEvent = {
      type: 'item-started',
      threadId: T,
      turnId: U,
      itemId: 'c',
      itemType: 'commandExecution',
    };
    expect(thread(reduce(emptyView, tool)).drafts).toEqual([]);
    const twice = reduceAll(emptyView, [started('a'), delta('hi', 'a'), started('a')]);
    expect(thread(twice).drafts.map(d => d.text)).toEqual(['hi']);
  });

  test('an item that starts with text keeps it', () => {
    expect(thread(reduceAll(emptyView, [started('a', U, 'Hel'), delta('lo', 'a')])).drafts[0]?.text).toBe('Hello');
  });

  test("item/completed ends the draft with the item's whole text; without a text the heard words stand", () => {
    const whole = thread(reduceAll(emptyView, [started(), delta('he'), done('m1', 'hello')]));
    expect(whole.drafts).toEqual([]);
    expect(whole.lastEnded).toEqual({ id: `${T}:m1`, itemId: 'm1', turnId: U, text: 'hello', reason: 'completed' });
    const bare = thread(reduceAll(emptyView, [started(), delta('he'), { ...done(), text: undefined } as CodexEvent]));
    expect(bare.lastEnded?.text).toBe('he');
    const unseen = thread(reduceAll(emptyView, [{ ...done('z'), text: undefined } as CodexEvent]));
    expect(unseen.lastEnded?.text).toBe('');
  });

  test('a completed item that is not an agent message changes nothing', () => {
    const view = reduceAll(emptyView, [started()]);
    const same = reduce(view, {
      type: 'item-completed',
      threadId: T,
      turnId: U,
      itemId: 'c',
      itemType: 'commandExecution',
    });
    expect(thread(same)).toEqual(thread(view));
  });

  test('a delta for an item whose start was not seen is counted, never drafted', () => {
    const view = reduceAll(emptyView, [delta('lost'), delta('more')]);
    expect(thread(view).drafts).toEqual([]);
    expect(thread(view).missedDeltas).toBe(2);
  });

  test('a draft stops growing at the cap and says so', () => {
    const big = 'x'.repeat(MAX_DRAFT_CHARS - 2);
    let view = reduceAll(emptyView, [started(), delta(big)]);
    expect(openDraft(thread(view))?.truncated).toBe(false);
    view = reduce(view, delta('abcdef'));
    expect(openDraft(thread(view))?.text.length).toBe(MAX_DRAFT_CHARS);
    expect(openDraft(thread(view))?.truncated).toBe(true);
    view = reduce(view, delta('more'));
    expect(openDraft(thread(view))?.text.length).toBe(MAX_DRAFT_CHARS);
  });

  test("turn/completed ends only that turn's drafts, newest last", () => {
    const view = reduceAll(emptyView, [
      started('a', 'old'),
      delta('o', 'a', 'old'),
      started('b', U),
      delta('n', 'b'),
      turnDone('completed', 'old'),
    ]);
    expect(thread(view).drafts.map(d => d.itemId)).toEqual(['b']);
    expect(thread(view).lastEnded).toMatchObject({ itemId: 'a', reason: 'turn-ended', text: 'o' });
    const noDrafts = reduce(view, turnDone('completed', 'nothing-open'));
    expect(thread(noDrafts).lastEnded?.itemId).toBe('a');
  });
});

describe('approvals', () => {
  test('held until resolved; asked twice with one id is one hold; a number and its string are different ids', () => {
    let view = reduceAll(emptyView, [ask(1), ask(1, U, 'changed'), ask('1')]);
    expect(thread(view).approvals.map(a => [a.rpcId, a.summary])).toEqual([
      [1, 'changed'],
      ['1', 'run it'],
    ]);
    view = reduce(view, { type: 'request-resolved', threadId: T, rpcId: 1 });
    expect(thread(view).approvals.map(a => a.rpcId)).toEqual(['1']);
    view = reduce(view, { type: 'request-resolved', threadId: T, rpcId: 'nope' });
    expect(thread(view).approvals).toHaveLength(1);
  });

  test('decisions travel with the hold', () => {
    const view = reduce(emptyView, { ...ask(1), decisions: ['accept', 'cancel'] } as CodexEvent);
    expect(thread(view).approvals[0]?.decisions).toEqual(['accept', 'cancel']);
  });

  test("a turn ending drops that turn's approvals only", () => {
    const view = reduceAll(emptyView, [ask(1, 'old'), ask(2, U), turnDone('completed', 'old')]);
    expect(thread(view).approvals.map(a => a.rpcId)).toEqual([2]);
  });
});

describe('a reconnect', () => {
  test('ends every open draft with what was heard, records the gap and forgets what it can no longer know', () => {
    const before = reduceAll(emptyView, [
      turnStarted(),
      status('active', ['waitingOnApproval']),
      ask(4),
      started('a'),
      delta('par', 'a'),
      started('b'),
      delta('t', 'b'),
    ]);
    const after = reduce(before, { type: 'reconnected', threadId: T });
    const t = thread(after);
    expect(t.drafts).toEqual([]);
    expect(t.lastEnded).toMatchObject({ itemId: 'b', reason: 'gap', text: 't' });
    expect(t.gaps).toEqual([{ reason: 'reconnect', turnId: U, itemIds: ['a', 'b'] }]);
    expect(t.status).toBe('unknown');
    expect(t.flags).toEqual([]);
    expect(t.activeTurnId).toBeUndefined();
    expect(t.approvals).toEqual([]);
    expect(isIdle(t)).toBe(false);
    expect(isBusy(t)).toBe(false);
  });

  test('deltas that come after it for the cut item are not drafted; its whole text arrives in item/completed', () => {
    let view = reduceAll(emptyView, [started(), delta('par'), { type: 'reconnected', threadId: T }]);
    view = reduceAll(view, [delta('tial'), done('m1', 'partial words')]);
    expect(thread(view).drafts).toEqual([]);
    expect(thread(view).missedDeltas).toBe(1);
    expect(thread(view).lastEnded).toMatchObject({ reason: 'completed', text: 'partial words' });
    // The NEXT item drafts normally.
    view = reduceAll(view, [started('next'), delta('ok', 'next')]);
    expect(openDraft(thread(view))?.text).toBe('ok');
  });

  test('a snapshot after it makes the thread known again, and it may be idle', () => {
    const view = reduceAll(emptyView, [
      turnStarted(),
      { type: 'reconnected', threadId: T },
      { type: 'thread-snapshot', threadId: T, status: 'idle', flags: [] },
    ]);
    expect(isIdle(thread(view))).toBe(true);
  });

  test('a reconnect with nothing open still records the gap (events may have been missed), without a turn', () => {
    const view = reduce(emptyView, { type: 'reconnected', threadId: T });
    expect(thread(view).gaps).toEqual([{ reason: 'reconnect', itemIds: [] }]);
    expect(thread(view).lastEnded).toBeUndefined();
  });

  test('only the newest gaps are kept', () => {
    let view: CodexView = emptyView;
    for (let i = 0; i < MAX_GAPS + 5; i += 1)
      view = reduceAll(view, [turnStarted(`t${i}`), { type: 'reconnected', threadId: T }]);
    const gaps = thread(view).gaps;
    expect(gaps).toHaveLength(MAX_GAPS);
    expect(gaps.at(-1)?.turnId).toBe(`t${MAX_GAPS + 4}`);
  });
});

describe('the view as a whole', () => {
  test('rate limits are account-level and merge: a sparse update never clears what was seen', () => {
    const window = { usedPercent: 10, windowMinutes: 300, resetsAt: 1 };
    let view = reduce(emptyView, {
      type: 'rate-limits',
      threadId: null,
      rateLimits: { limitId: 'codex', primary: window, planType: 'plus' },
    });
    view = reduce(view, {
      type: 'rate-limits',
      threadId: null,
      rateLimits: { secondary: { ...window, usedPercent: 50 } },
    });
    view = reduce(view, {
      type: 'rate-limits',
      threadId: null,
      rateLimits: { primary: { ...window, usedPercent: 12 } },
    });
    expect(view.rateLimits).toEqual({
      limitId: 'codex',
      planType: 'plus',
      primary: { ...window, usedPercent: 12 },
      secondary: { ...window, usedPercent: 50 },
    });
    expect(view.threads.size).toBe(0);
  });

  test('threads do not touch each other', () => {
    const view = reduceAll(emptyView, [
      status('active'),
      { type: 'thread-status', threadId: 'side', status: 'idle', flags: [] },
    ]);
    expect(thread(view).status).toBe('active');
    expect(thread(view, 'side').status).toBe('idle');
  });

  test('reduce never changes its input', () => {
    const view = reduceAll(emptyView, [started(), delta('a')]);
    const frozen = structuredClone(thread(view));
    reduceAll(view, [delta('b'), done(), turnDone(), { type: 'reconnected', threadId: T }]);
    expect(thread(view)).toEqual(frozen);
    expect(emptyView.threads.size).toBe(0);
  });

  test('the same events give the same view (replay is deterministic)', () => {
    const events = recorded('approval-decline');
    expect(reduceAll(emptyView, events)).toEqual(reduceAll(emptyView, events));
  });
});
