import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import {
  applyTextOp,
  composeTextOps,
  diffToTextOp,
  normalizeTextOp,
  DRAFT_EDIT_BUDGET,
  type DraftClientFrame,
  type DraftServerFrame,
  draftFrameBytes,
  type TextOp,
  transformTextOps,
} from '../../../../contract/index.ts';
import {
  applyDisconnect,
  applyItems,
  applyLocalItems,
  applyLocalText,
  applyResync,
  applyServerFrame,
  initialSharedDraftState,
  type SharedDraftSyncState,
  splitTextOp,
  textsOnTheWay,
} from '../../../../app/composer/shared-draft-sync.ts';

const G = 'gen-1';
const AT = '2026-11-01T00:00:00.000Z' as Instant;

const counter = (prefix: string) => {
  let next = 0;
  return () => `${prefix}${++next}`;
};

const snapshot = (text: string, rev = 0, epoch = 0): DraftServerFrame => ({
  kind: 'snapshot',
  snapshot: {
    v: 1,
    ferret: 'mvuc7tsf-0c3d50df' as FerretId,
    generation: G,
    epoch,
    rev,
    text,
    items: [],
    updatedAt: AT,
  },
});

const applied = (text: TextOp, rev: number, epoch = 0) => ({
  generation: G,
  epoch,
  rev,
  text,
  add: [],
  remove: [],
});

/** A connected copy, already at `text`. */
const synced = (text: string, rev = 0): SharedDraftSyncState =>
  applyServerFrame(initialSharedDraftState(text), snapshot(text, rev), counter('x')).state;

describe('applyLocalText', () => {
  test('sends the first edit at once, and folds what follows into one edit behind it', () => {
    const ids = counter('e');
    const first = applyLocalText(synced('hi', 3), 'hi!', ids);
    const second = applyLocalText(first.state, 'hi!!', ids);
    const third = applyLocalText(second.state, 'hi!!?', ids);

    expect(first.send).toEqual([
      { kind: 'edit', id: 'e1', edit: { generation: G, epoch: 0, base: 3, text: [2, '!'] } },
    ]);
    expect(second.send).toEqual([]);
    expect(third.state.buffer).toEqual({ op: [3, '!?'], add: [], remove: [], sent: false });
    expect(third.state.text).toBe('hi!!?');
  });

  test('marks a send, even when the text was already empty', () => {
    const ids = counter('e');
    const sent = applyLocalText(synced('go', 1), '', ids, true);
    const nothing = applyLocalText(synced('', 1), '', ids, true);
    expect(sent.send).toMatchObject([{ edit: { text: [-2], sent: true } }]);
    expect(nothing.send).toMatchObject([{ edit: { text: [], sent: true } }]);
  });

  test('keeps a send marked when it is folded behind an edit in flight', () => {
    const ids = counter('e');
    const typing = applyLocalText(synced('a'), 'ab', ids);
    const sent = applyLocalText(typing.state, '', ids, true);
    expect(sent.state.buffer).toEqual({ op: [-2], add: [], remove: [], sent: true });
  });

  test('changes nothing for the same text, and only holds the text before the first snapshot', () => {
    const ids = counter('e');
    const same = applyLocalText(synced('a'), 'a', ids);
    const early = applyLocalText(initialSharedDraftState(''), 'typed before connecting', ids);
    expect(same.send).toEqual([]);
    expect(early).toEqual({
      state: { text: 'typed before connecting', items: [], serverItems: [], resyncing: false, typed: true },
      send: [],
    });
  });
});

describe('applyServerFrame', () => {
  test('adopts the daemon draft on first contact, and offers back different words it held', () => {
    const ids = counter('e');
    const empty = applyServerFrame(initialSharedDraftState(''), snapshot('from the phone', 4), ids);
    const different = applyServerFrame(initialSharedDraftState('old laptop words'), snapshot('from the phone', 4), ids);
    const blank = applyServerFrame(initialSharedDraftState('   '), snapshot('from the phone', 4), ids);

    expect(empty.state).toEqual({
      text: 'from the phone',
      serverText: 'from the phone',
      items: [],
      serverItems: [],
      position: { generation: G, epoch: 0, rev: 4 },
      resyncing: false,
    });
    expect(different.state.text).toBe('from the phone');
    expect(different.conflict).toBe('old laptop words');
    expect(blank.conflict).toBeUndefined();
  });

  test('pushes what this device held when the daemon has nothing yet', () => {
    const step = applyServerFrame(initialSharedDraftState('kept locally'), snapshot(''), counter('e'));
    expect(step.state.text).toBe('kept locally');
    expect(step.send).toEqual([
      { kind: 'edit', id: 'e1', edit: { generation: G, epoch: 0, base: 0, text: ['kept locally'] } },
    ]);
  });

  test('words typed here before the first snapshot are the draft when the daemon holds none — never a conflict, though the draft has been used before', () => {
    // The first keystroke on a page that connects after the person starts: the ferret's draft is empty because its
    // last words were SENT (epoch 2), and nobody else is typing. This is not a second device.
    const ids = counter('e');
    const typed = applyLocalText(initialSharedDraftState(''), 'h', ids).state;
    const step = applyServerFrame(typed, snapshot('', 5, 2), ids);

    expect(step.conflict).toBeUndefined();
    expect(step.state.text).toBe('h');
    expect(step.send).toEqual([{ kind: 'edit', id: 'e1', edit: { generation: G, epoch: 2, base: 5, text: ['h'] } }]);
  });

  describe('a send whose clear was never answered, and the line comes back', () => {
    /** 'ok' sent here in message 0: its clear is on its way when the line dies. */
    const sentAndCut = (): SharedDraftSyncState =>
      applyDisconnect(applyLocalText(synced('ok', 1), '', counter('e'), true).state);

    test('to the same message: the sent words still go', () => {
      const step = applyServerFrame(sentAndCut(), snapshot('ok', 1), counter('n'));
      expect(step.state.text).toBe('');
      expect(step.send).toMatchObject([{ kind: 'edit', edit: { epoch: 0, base: 1, text: [-2], sent: true } }]);
      expect(step.conflict).toBeUndefined();
    });

    test('to a later message another device is typing: its words stay, here and everywhere', () => {
      const step = applyServerFrame(sentAndCut(), snapshot('a long draft', 7, 1), counter('n'));
      expect(step.state.text).toBe('a long draft');
      expect(step.send).toEqual([]);
      expect(step.conflict).toBeUndefined();
    });

    test('the same after a refusal: the edit is gone, the message it was made in is not', () => {
      const step = applyServerFrame(applyResync(sentAndCut()), snapshot('a long draft', 7, 1), counter('n'));
      expect(step.state.text).toBe('a long draft');
      expect(step.send).toEqual([]);
    });

    test('to a later message, with new words typed here since: those stay, and the other device’s are offered back', () => {
      const typed = applyLocalText(sentAndCut(), 'next', counter('t')).state;
      const step = applyServerFrame(typed, snapshot('a long draft', 7, 1), counter('n'));
      expect(step.state.text).toBe('next');
      expect(step.conflict).toBe('a long draft');
    });
  });

  test('a kept text longer than the machine can hold stays in the box after a reload; the machine’s words are offered back', () => {
    const long = 'x'.repeat(16_001);
    const met = applyServerFrame(initialSharedDraftState(long), snapshot('older words', 3, 1), counter('a'));
    expect(met.state.text).toBe(long);
    expect(met.conflict).toBe('older words');
    // A kept text the machine could have held gives way to it, as ever.
    const kept = applyServerFrame(initialSharedDraftState('kept'), snapshot('older words', 3, 1), counter('a'));
    expect(kept.state.text).toBe('older words');
  });

  test('a text too long for the machine is not sent while it is, and goes when it is short enough; its send clears the draft', () => {
    const next = counter('a');
    const met = applyServerFrame(initialSharedDraftState(''), snapshot('Hello', 3, 1), next).state;
    const long = `Hello${'x'.repeat(16_000)}`;
    const held = applyLocalText(met, long, next);
    expect(held.send).toEqual([]);
    expect(held.state.text).toBe(long);
    // Still too long: nothing goes, however often a key is pressed.
    const more = applyLocalText(held.state, `${long}y`, next);
    expect(more.send).toEqual([]);
    const short = applyLocalText(more.state, 'Hello again', next);
    expect(short.send).toHaveLength(1);
    expect(short.send[0]).toMatchObject({ kind: 'edit', edit: { text: [5, ' again'] } });
    expect(short.state.buffer).toBeUndefined();
    const sent = applyLocalText(more.state, '', next, true);
    expect(sent.send).toHaveLength(1);
    expect(sent.send[0]).toMatchObject({ edit: { text: [-5], sent: true } });
    // Back to the very words the machine holds: nothing is left to send.
    expect(applyLocalText(more.state, 'Hello', next)).toMatchObject({ send: [], state: { text: 'Hello' } });
  });

  test('a file put beside a text too long for the machine goes at once, and the text still waits', () => {
    const photo = (id: string) => ({ kind: 'attachment' as const, id, name: 'a.png', mime: 'image/png', bytes: 4 });
    const next = counter('a');
    const met = applyServerFrame(initialSharedDraftState(''), snapshot('Hello', 3, 1), next).state;
    const long = `Hello${'x'.repeat(16_000)}`;
    const step = applyLocalItems(applyLocalText(met, long, next).state, { add: [photo('a')] }, next);
    expect(step.send).toEqual([
      { kind: 'edit', id: 'a1', edit: { generation: G, epoch: 1, base: 3, text: [5], add: [photo('a')] } },
    ]);
    const met2 = applyServerFrame(
      step.state,
      { kind: 'ack', id: 'a1', applied: { ...applied([5], 4, 1), add: [photo('a')] }, epoch: 1, rev: 4 },
      next,
    );
    expect(met2.send).toEqual([]);
    expect(met2.state).toMatchObject({ text: long, items: [photo('a')] });
    // The send takes both out.
    const sent = applyLocalText(met2.state, '', next, true);
    expect(sent.send[0]).toMatchObject({ edit: { text: [-5], sent: true } });
  });

  describe('a file on its way beside a text too long for the machine', () => {
    const photo = { kind: 'attachment' as const, id: 'a', name: 'a.png', mime: 'image/png', bytes: 4 };
    const beside = () => {
      const next = counter('a');
      const met = applyServerFrame(initialSharedDraftState(''), snapshot('Hello', 3, 1), next).state;
      const held = applyLocalText(met, `Hello${'x'.repeat(16_000)}`, next).state;
      return { next, flying: applyLocalItems(held, { add: [photo] }, next).state };
    };
    const ack = (id: string, change: Partial<ReturnType<typeof applied>>, rev: number): DraftServerFrame => ({
      kind: 'ack',
      id,
      applied: { ...applied([5], rev, 1), ...change } as ReturnType<typeof applied>,
      epoch: 1,
      rev,
    });

    test('Send pressed meanwhile takes the text and the file out, once the file has landed', () => {
      const { next, flying } = beside();
      const emptied = applyLocalItems(applyLocalText(flying, '', next, true).state, { remove: ['a'] }, next);
      expect(emptied.send).toEqual([]);
      const landed = applyServerFrame(emptied.state, ack('a1', { add: [photo] as never[] }, 4), next);
      expect(landed.send).toEqual([
        { kind: 'edit', id: 'a2', edit: { generation: G, epoch: 1, base: 4, text: [-5], remove: ['a'], sent: true } },
      ]);
      expect(landed.state).toMatchObject({ text: '', items: [] });
    });

    test('it is not added a second time when the text is short enough, and goes alone when it is taken off', () => {
      const { next, flying } = beside();
      const landed = applyServerFrame(flying, ack('a1', { add: [photo] as never[] }, 4), next).state;
      const short = applyLocalText(landed, 'Hello again', next);
      expect(short.send).toEqual([
        { kind: 'edit', id: 'a2', edit: { generation: G, epoch: 1, base: 4, text: [5, ' again'] } },
      ]);
      expect(short.state.items).toEqual([photo]);
      const off = applyLocalItems(landed, { remove: ['a'] }, next);
      expect(off.send).toEqual([
        { kind: 'edit', id: 'a3', edit: { generation: G, epoch: 1, base: 4, text: [5], remove: ['a'] } },
      ]);
      expect(off.state.items).toEqual([]);
    });
  });

  test('another device’s words go into a text that waits here for being too long', () => {
    const next = counter('a');
    const met = applyServerFrame(initialSharedDraftState(''), snapshot('Hello', 3, 1), next).state;
    const long = `Hello${'x'.repeat(16_000)}`;
    const held = applyLocalText(met, long, next).state;
    const theirs = applyServerFrame(
      held,
      { kind: 'edit', applied: applied(['Oh. ', 5], 4, 1), epoch: 1, rev: 4 },
      next,
    );
    expect(theirs.state.text).toBe(`Oh. ${long}`);
    expect(theirs.send).toEqual([]);
    // They cut enough of it elsewhere: what waited here is short enough now, and goes.
    const fits = applyLocalText(met, `Hello${'x'.repeat(15_996)}`, next).state;
    const cut = applyServerFrame(fits, { kind: 'edit', applied: applied([-5], 4, 1), epoch: 1, rev: 4 }, next);
    expect(cut.state.text).toBe('x'.repeat(15_996));
    expect(cut.send).toHaveLength(1);
    expect(cut.state.buffer).toBeUndefined();
  });

  test('words typed here before the first snapshot stay in the box when the daemon holds other words; the daemon’s are offered back (F8188)', () => {
    const ids = counter('e');
    const typed = applyLocalText(initialSharedDraftState(''), 'h', ids).state;
    const step = applyServerFrame(typed, snapshot('from the phone', 5, 2), ids);

    expect(step.state.text).toBe('h');
    expect(step.conflict).toBe('from the phone');
    expect(step.send).toEqual([
      { kind: 'edit', id: 'e1', edit: { generation: G, epoch: 2, base: 5, text: ['h', -14] } },
    ]);
  });

  test("applies another device's edit past this device's unanswered typing, and reports it for the caret", () => {
    // Arrange — "hello" at rev 1; this device typed " world" (in flight) and "!" (buffered).
    const ids = counter('e');
    let state = applyLocalText(synced('hello', 1), 'hello world', ids).state;
    state = applyLocalText(state, 'hello world!', ids).state;

    // Act — the phone's "oh " at the start arrives as rev 2.
    const step = applyServerFrame(state, { kind: 'edit', applied: applied(['oh ', 5], 2), epoch: 0, rev: 2 }, ids);

    // Assert
    expect(step.state.text).toBe('oh hello world!');
    expect(step.remote).toEqual(['oh ', 12]);
    expect(step.state.position?.rev).toBe(2);
    expect(step.state.inflight?.op).toEqual([8, ' world']);
  });

  test('sends the buffered edit once the one in flight is answered, against the new revision', () => {
    const ids = counter('e');
    let state = applyLocalText(synced('a', 1), 'ab', ids).state;
    state = applyLocalText(state, 'abc', ids).state;
    const step = applyServerFrame(
      state,
      { kind: 'ack', id: 'e1', applied: applied([1, 'b'], 2), epoch: 0, rev: 2 },
      ids,
    );
    expect(step.send).toEqual([{ kind: 'edit', id: 'e2', edit: { generation: G, epoch: 0, base: 2, text: [2, 'c'] } }]);
    const idle = applyServerFrame(
      step.state,
      { kind: 'ack', id: 'e2', applied: applied([2, 'c'], 3), epoch: 0, rev: 3 },
      ids,
    );
    expect(idle.state).toEqual({
      text: 'abc',
      serverText: 'abc',
      items: [],
      serverItems: [],
      position: { generation: G, epoch: 0, rev: 3 },
      resyncing: false,
    });
  });

  test('never moves back for an answer older than what it has heard: a repeat is answered where its first copy landed', () => {
    const ids = counter('e');
    const state = applyLocalText(synced('a', 3), 'ab', ids).state;
    const step = applyServerFrame(
      state,
      { kind: 'ack', id: 'e1', applied: applied([1, 'b'], 2), epoch: 0, rev: 2 },
      ids,
    );
    expect(step.state).toMatchObject({ text: 'ab', position: { generation: G, epoch: 0, rev: 3 }, resyncing: false });
    expect(step.state.inflight).toBeUndefined();
    const older = applyServerFrame(
      applyLocalText({ ...synced('a', 0), position: { generation: G, epoch: 2, rev: 0 } }, 'ab', ids).state,
      { kind: 'ack', id: 'e2', applied: applied([1, 'b'], 9, 1), epoch: 1, rev: 9 },
      ids,
    );
    expect(older.state.position).toEqual({ generation: G, epoch: 2, rev: 0 });
  });

  test("takes its own edit, replayed after a reconnect, as answered — and ignores answers that aren't its", () => {
    const ids = counter('e');
    const state = applyLocalText(synced('', 0), 'train', ids).state;
    const replayed = applyServerFrame(
      state,
      { kind: 'edit', id: 'e1', applied: applied(['train'], 1), epoch: 0, rev: 1 },
      ids,
    );
    const stray = applyServerFrame(state, { kind: 'ack', id: 'zzz', applied: applied([], 1), epoch: 0, rev: 1 }, ids);
    expect(replayed.state.inflight).toBeUndefined();
    expect(replayed.state.text).toBe('train');
    expect(stray.state).toBe(state);
  });

  test('resends an edit the LAST stream left unanswered on ready, moved to where the copy now stands', () => {
    const ids = counter('e');
    let state = applyLocalText(synced('ab', 1), 'abX', ids).state;
    state = applyDisconnect(state);
    state = applyServerFrame(state, { kind: 'edit', applied: applied(['>', 2], 2), epoch: 0, rev: 2 }, ids).state;
    const step = applyServerFrame(state, { kind: 'ready' }, ids);
    expect(step.send).toEqual([{ kind: 'edit', id: 'e1', edit: { generation: G, epoch: 0, base: 2, text: [3, 'X'] } }]);
    // Resent once: a second ready (or the next stream's) does not send it again while it is on its way.
    expect(applyServerFrame(step.state, { kind: 'ready' }, ids).send).toEqual([]);
    expect(applyServerFrame(synced('a'), { kind: 'ready' }, ids).send).toEqual([]);
    expect(applyDisconnect(synced('a'))).toEqual(synced('a'));
  });

  test('never sends the first-contact edit twice: it goes with the snapshot, and ready leaves it alone', () => {
    const ids = counter('e');
    const pushed = applyServerFrame(initialSharedDraftState('mine'), snapshot(''), ids);
    expect(pushed.send).toHaveLength(1);
    expect(applyServerFrame(pushed.state, { kind: 'ready' }, ids).send).toEqual([]);
  });

  test('on a refusal holds everything, asks for the whole draft, and keeps the words typed here on top of it (F8188)', () => {
    const ids = counter('e');
    const state = applyLocalText(synced('a', 1), 'a typed', ids).state;
    const refused = applyServerFrame(state, { kind: 'error', id: 'e1', code: 'shared_draft_stale', message: 'x' }, ids);
    const held = applyLocalText(refused.state, 'a typed more', ids);
    const back = applyServerFrame(held.state, snapshot('', 0, 1), ids);

    expect(refused.resync).toBe(true);
    expect(held.send).toEqual([]);
    // The person's words are the newest: they stay, and go to the daemon on top of its draft.
    expect(back.state.text).toBe('a typed more');
    expect(back.conflict).toBeUndefined();
    expect(back.send).toEqual([
      { kind: 'edit', id: 'e2', edit: { generation: G, epoch: 1, base: 0, text: ['a typed more'] } },
    ]);
    // A different draft on the daemon is offered back instead of replacing them.
    expect(applyServerFrame(held.state, snapshot('theirs', 3, 1), ids).conflict).toBe('theirs');
    expect(applyServerFrame(state, { kind: 'error', id: 'other', code: 'x', message: 'x' }, ids).state).toBe(state);
  });

  test('ignores frames for other people, and edits before it knows its position', () => {
    const ids = counter('e');
    const state = synced('a');
    expect(applyServerFrame(state, { kind: 'presence', peer: 'p', device: 'Phone', typing: true }, ids).state).toBe(
      state,
    );
    expect(applyServerFrame(state, { kind: 'left', peer: 'p' }, ids).state).toBe(state);
    const blind = initialSharedDraftState('x');
    expect(applyServerFrame(blind, { kind: 'edit', applied: applied(['y'], 1), epoch: 0, rev: 1 }, ids).state).toBe(
      blind,
    );
    expect(applyServerFrame(blind, { kind: 'ready' }, ids).state).toBe(blind);
  });
});

/**
 * The daemon's sequencing rule, restated: transform an edit past history since its base, apply it,
 * answer the composer that made it with an ack and everyone else with an edit.
 */
class Sequencer {
  text = '';
  readonly history: TextOp[] = [];
  readonly inboxes = new Map<string, DraftServerFrame[]>();

  receive(from: string, frame: DraftClientFrame): void {
    if (frame.kind !== 'edit') return;
    let op = frame.edit.text ?? [this.text.length];
    for (const earlier of this.history.slice(frame.edit.base)) op = transformTextOps(earlier, op)[1];
    op = normalizeTextOp(op);
    this.text = applyTextOp(this.text, op);
    this.history.push(op);
    const rev = this.history.length;
    for (const [client, inbox] of this.inboxes)
      inbox.push(
        client === from
          ? { kind: 'ack', id: frame.id, applied: applied(op, rev), epoch: 0, rev }
          : { kind: 'edit', applied: applied(op, rev), epoch: 0, rev },
      );
  }
}

const random = (seed: number) => {
  let state = seed;
  return (bound: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % bound;
  };
};

describe('two and three devices typing at once', () => {
  test('every copy ends on the same text as the daemon (500 seeded runs)', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const next = random(seed);
      const names = next(2) === 0 ? ['phone', 'laptop'] : ['phone', 'laptop', 'tablet'];
      const server = new Sequencer();
      const clients = new Map<string, SharedDraftSyncState>();
      const outboxes = new Map<string, DraftClientFrame[]>();
      const ids = new Map(names.map(name => [name, counter(`${name}-`)]));
      for (const name of names) {
        server.inboxes.set(name, [snapshot('')]);
        clients.set(name, initialSharedDraftState(''));
        outboxes.set(name, []);
      }
      const deliverDown = (name: string): void => {
        const frame = server.inboxes.get(name)?.shift();
        if (frame === undefined) return;
        const step = applyServerFrame(clients.get(name) as SharedDraftSyncState, frame, ids.get(name) as () => string);
        clients.set(name, step.state);
        outboxes.get(name)?.push(...step.send);
      };
      for (const name of names) deliverDown(name);
      for (let action = 0; action < 60; action += 1) {
        const name = names[next(names.length)] as string;
        const choice = next(3);
        if (choice === 0) {
          const state = clients.get(name) as SharedDraftSyncState;
          const at = next(state.text.length + 1);
          const cut = next(2) === 0 ? next(Math.min(3, state.text.length - at) + 1) : 0;
          const text = `${state.text.slice(0, at)}${'xyz'[next(3)]}${state.text.slice(at + cut)}`;
          const step = applyLocalText(state, text, ids.get(name) as () => string);
          clients.set(name, step.state);
          outboxes.get(name)?.push(...step.send);
        } else if (choice === 1) {
          const frame = outboxes.get(name)?.shift();
          if (frame !== undefined) server.receive(name, frame);
        } else deliverDown(name);
      }
      // Drain everything.
      for (let round = 0; round < 1_000; round += 1) {
        let moved = false;
        for (const name of names) {
          const frame = outboxes.get(name)?.shift();
          if (frame !== undefined) {
            server.receive(name, frame);
            moved = true;
          }
          if ((server.inboxes.get(name)?.length ?? 0) > 0) {
            deliverDown(name);
            moved = true;
          }
        }
        if (!moved) break;
      }
      for (const name of names) {
        const text = clients.get(name)?.text;
        if (text !== server.text)
          throw new Error(`seed ${seed}: ${name} has ${JSON.stringify(text)}, daemon ${JSON.stringify(server.text)}`);
      }
    }
  });
});

describe('edits too big for one frame (review L2)', () => {
  test('splitTextOp: the two halves, run in turn, are exactly the edit, and the first inserts no more than asked (2,000 seeded)', () => {
    for (let seed = 1; seed <= 2_000; seed += 1) {
      const next = random(seed * 31);
      const before = 'ab😀c"d'.repeat(next(4));
      const after = `${before.slice(0, next(before.length + 1))}${'x😀"\\'.repeat(next(5))}${before.slice(next(before.length + 1))}`;
      const op = diffToTextOp(before, after);
      const budget = next(6);
      const [first, second] = splitTextOp(op, budget);
      const inserted = first.reduce<number>((total, c) => total + (typeof c === 'string' ? c.length : 0), 0);
      if (inserted > budget) throw new Error(`seed ${seed}: first inserts ${inserted} > ${budget}`);
      if (applyTextOp(applyTextOp(before, first), second) !== after) throw new Error(`seed ${seed}: halves differ`);
      expect(composeTextOps(first, second).length).toBeGreaterThanOrEqual(0);
    }
  });

  test('never cuts a surrogate pair', () => {
    const [first, second] = splitTextOp(['😀😀'], 3);
    expect(first).toEqual(['😀']);
    expect(second).toEqual([2, '😀']);
  });

  test('sends a paste of 16,000 quote marks as several edits, each within the budget, ending on the same text', () => {
    const ids = counter('e');
    const quotes = '"'.repeat(16_000);
    let step = applyLocalText(synced('', 0), quotes, ids);
    const frames = [...step.send];
    let rev = 0;
    let server = '';
    while (step.state.inflight !== undefined) {
      const frame = step.send[0] ?? frames.at(-1);
      expect(draftFrameBytes(frame)).toBeLessThanOrEqual(DRAFT_EDIT_BUDGET);
      const edit = frame?.kind === 'edit' ? frame.edit : undefined;
      server = applyTextOp(server, edit?.text ?? []);
      rev += 1;
      step = applyServerFrame(
        step.state,
        { kind: 'ack', id: step.state.inflight.id, applied: applied(edit?.text ?? [], rev), epoch: 0, rev },
        ids,
      );
      frames.push(...step.send);
    }
    expect(rev).toBeGreaterThan(1);
    expect(server).toBe(quotes);
    expect(step.state.text).toBe(quotes);
  });

  test('keeps a send marked on the last part only', () => {
    const ids = counter('e');
    const quotes = '"'.repeat(16_000);
    const typed = applyLocalText(synced('', 0), 'x', ids).state;
    const queued = applyLocalText(typed, quotes, ids).state;
    const step = applyServerFrame(queued, { kind: 'ack', id: 'e1', applied: applied(['x'], 1), epoch: 0, rev: 1 }, ids);
    expect(step.send[0]).toMatchObject({ edit: { base: 1 } });
    expect((step.send[0] as { edit: { sent?: boolean } }).edit.sent).toBeUndefined();
    expect(step.state.buffer).toBeDefined();
  });

  test('a stream closed for a frame too big starts again from the whole draft, keeping what was unanswered (F8188)', () => {
    const ids = counter('e');
    const state = applyResync(applyLocalText(synced('a', 1), 'a typed', ids).state);
    expect(state.inflight).toBeUndefined();
    expect(state.resyncing).toBe(true);
    const back = applyServerFrame(state, snapshot('a', 2), ids);
    expect(back.state.text).toBe('a typed');
    expect(back.conflict).toBeUndefined();
    expect(back.send).toMatchObject([{ edit: { base: 2, text: [1, ' typed'] } }]);
  });

  test('a send’s own words, unanswered when the copy is read again, are never offered back (F8188)', () => {
    // The box was emptied by a send; the daemon still holds the sent words when the re-read comes.
    const ids = counter('e');
    const state = applyResync(applyLocalText(synced('ship it', 1), '', ids, true).state);
    const back = applyServerFrame(state, snapshot('ship it', 1), ids);
    expect(back.state.text).toBe('');
    expect(back.conflict).toBeUndefined();
    expect(back.send).toMatchObject([{ edit: { base: 1, text: [-7], sent: true } }]);
  });
});

describe('files and places in the shared draft', () => {
  const photo = (id: string) => ({ kind: 'attachment' as const, id, name: `${id}.png`, mime: 'image/png', bytes: 4 });
  const place = {
    kind: 'location' as const,
    id: 'location',
    latitude: 1,
    longitude: 2,
    accuracyMeters: 5,
    capturedAt: 9,
  };

  test('applies remove before add, once per id, keeping order', () => {
    expect(applyItems([photo('a'), photo('b')], [photo('c'), photo('c'), photo('a')], ['a'])).toEqual([
      photo('b'),
      photo('c'),
      photo('a'),
    ]);
  });

  test('sends an added file as an edit that keeps the text, and folds later changes behind it', () => {
    const ids = counter('e');
    const first = applyLocalItems(synced('caption', 2), { add: [photo('a')] }, ids);
    const second = applyLocalItems(first.state, { add: [photo('b')], remove: ['a'] }, ids);

    expect(first.send).toEqual([
      { kind: 'edit', id: 'e1', edit: { generation: G, epoch: 0, base: 2, text: [7], add: [photo('a')] } },
    ]);
    expect(first.state.items).toEqual([photo('a')]);
    expect(second.send).toEqual([]);
    expect(second.state.items).toEqual([photo('b')]);
    // Folded: the buffered removal of "a" stays, "b" is added.
    expect(second.state.buffer).toMatchObject({ add: [photo('b')], remove: ['a'] });
  });

  test('a file added then removed before anything was sent nets out in the buffer', () => {
    const ids = counter('e');
    let state = applyLocalText(synced('', 0), 'x', ids).state;
    state = applyLocalItems(state, { add: [photo('a')] }, ids).state;
    state = applyLocalItems(state, { remove: ['a'] }, ids).state;
    expect(state.buffer).toMatchObject({ add: [], remove: ['a'] });
    expect(state.items).toEqual([]);
  });

  test('removing what is not there is nothing at all', () => {
    const state = synced('a');
    expect(applyLocalItems(state, { remove: ['ghost'] }, counter('e'))).toEqual({ state, send: [] });
  });

  test("takes another device's files as they arrive, on top of this device's unanswered ones", () => {
    const ids = counter('e');
    const mine = applyLocalItems(synced('', 0), { add: [photo('mine')] }, ids).state;
    const step = applyServerFrame(
      mine,
      {
        kind: 'edit',
        applied: { generation: G, epoch: 0, rev: 1, text: [], add: [photo('theirs')], remove: [] },
        epoch: 0,
        rev: 1,
      },
      ids,
    );
    expect(step.state.serverItems).toEqual([photo('theirs')]);
    expect(step.state.items).toEqual([photo('theirs'), photo('mine')]);
    const acked = applyServerFrame(
      step.state,
      {
        kind: 'ack',
        id: 'e1',
        applied: { generation: G, epoch: 0, rev: 2, text: [], add: [photo('mine')], remove: [] },
        epoch: 0,
        rev: 2,
      },
      ids,
    );
    expect(acked.state.serverItems).toEqual([photo('theirs'), photo('mine')]);
  });

  test('on first contact, everything this device held joins the draft along with its words', () => {
    const ids = counter('e');
    const held = applyLocalItems(initialSharedDraftState('look'), { add: [photo('a'), place] }, ids).state;
    const step = applyServerFrame(held, snapshot(''), ids);
    expect(step.send).toEqual([
      { kind: 'edit', id: 'e1', edit: { generation: G, epoch: 0, base: 0, text: ['look'], add: [photo('a'), place] } },
    ]);
    expect(step.state.items).toEqual([photo('a'), place]);
  });

  test('files are added again after a refusal or a first contact with other words, but words are offered back', () => {
    const ids = counter('e');
    // First contact, the daemon already has other words: this device's file still joins.
    const first = applyServerFrame(
      applyLocalItems(initialSharedDraftState('mine'), { add: [photo('a')] }, ids).state,
      snapshot('theirs'),
      ids,
    );
    expect(first.conflict).toBe('mine');
    expect(first.send).toMatchObject([{ edit: { text: [6], add: [photo('a')] } }]);

    // A refused edit that was adding a file, plus one added while waiting: both are added again.
    let state = applyLocalItems(synced('', 0), { add: [photo('b')] }, ids).state;
    state = applyServerFrame(state, { kind: 'error', id: 'e2', code: 'shared_draft_stale', message: 'x' }, ids).state;
    state = applyLocalItems(state, { add: [photo('c')] }, ids).state;
    const back = applyServerFrame(state, snapshot('', 0, 1), ids);
    expect(back.send).toMatchObject([{ edit: { epoch: 1, add: [photo('b'), photo('c')] } }]);
  });

  test('a snapshot that already holds the files adds nothing again', () => {
    const ids = counter('e');
    const held = applyLocalItems(initialSharedDraftState(''), { add: [photo('a')] }, ids).state;
    const frame: DraftServerFrame = {
      kind: 'snapshot',
      snapshot: {
        v: 1,
        ferret: 'mvuc7tsf-0c3d50df' as FerretId,
        generation: G,
        epoch: 0,
        rev: 1,
        text: '',
        items: [photo('a')],
        updatedAt: AT,
      },
    };
    expect(applyServerFrame(held, frame, ids).send).toEqual([]);
  });
});

describe('files and places with edits split for the wire', () => {
  const photo = (id: string) => ({ kind: 'attachment' as const, id, name: `${id}.png`, mime: 'image/png', bytes: 4 });

  test('a big first-contact push sends its files with the first part and the rest of the words after', () => {
    const ids = counter('e');
    const quotes = '"'.repeat(16_000);
    const held = applyLocalItems(initialSharedDraftState(quotes), { add: [photo('a')] }, ids).state;
    const step = applyServerFrame(held, snapshot(''), ids);
    expect(step.send).toHaveLength(1);
    expect(step.send[0]).toMatchObject({ edit: { add: [photo('a')] } });
    expect(draftFrameBytes(step.send[0])).toBeLessThanOrEqual(DRAFT_EDIT_BUDGET);
    expect(step.state.buffer).toMatchObject({ add: [], remove: [] });
    expect(step.state.items).toEqual([photo('a')]);
  });

  test('a resync after a frame too big remembers the files it was adding, to add again', () => {
    const ids = counter('e');
    const adding = applyLocalItems(synced('', 0), { add: [photo('a')] }, ids).state;
    const resync = applyResync(adding);
    expect(resync.lost).toEqual([photo('a')]);
    expect(applyServerFrame(resync, snapshot('', 0, 1), ids).send).toMatchObject([{ edit: { add: [photo('a')] } }]);
    expect(applyResync(synced('a')).lost).toBeUndefined();
  });
});

describe('textsOnTheWay: where the machine may be left when this device stops now', () => {
  test('names the confirmed words, those with the edit in flight, and all of them; nothing once all is answered', () => {
    const ids = counter('e');
    const one = applyLocalText(synced('a', 1), 'ab', ids).state;
    const two = applyLocalText(one, 'abcd', ids).state;
    const acked = applyServerFrame(
      two,
      { kind: 'ack', id: 'e1', applied: applied([1, 'b'], 2), epoch: 0, rev: 2 },
      ids,
    ).state;
    const idle = applyServerFrame(
      acked,
      { kind: 'ack', id: 'e2', applied: applied([2, 'cd'], 3), epoch: 0, rev: 3 },
      ids,
    ).state;

    expect(textsOnTheWay(two)).toEqual(['a', 'ab', 'abcd']);
    expect(textsOnTheWay(acked)).toEqual(['ab', 'abcd']);
    expect(textsOnTheWay(idle)).toBeUndefined();
    expect(textsOnTheWay(initialSharedDraftState('typed before any answer'))).toBeUndefined();
  });

  test('follows an edit of another device, and forgets words it cannot follow', () => {
    const ids = counter('e');
    const mine = applyLocalText(synced('a', 1), 'ab', ids).state;
    const both = applyServerFrame(mine, { kind: 'edit', applied: applied(['> ', 1], 2), epoch: 0, rev: 2 }, ids).state;
    expect(both.text).toBe('> ab');
    expect(textsOnTheWay(both)).toEqual(['> a', '> ab']);
    const lost = applyServerFrame(
      { ...mine, serverText: 'not what it was' },
      { kind: 'edit', applied: applied(['> ', 1], 2), epoch: 0, rev: 2 },
      ids,
    ).state;
    expect(textsOnTheWay(lost)).toBeUndefined();
  });
});
