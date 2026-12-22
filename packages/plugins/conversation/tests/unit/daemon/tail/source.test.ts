import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SyncRecord } from '@ferretry/kernel/contract';
import { jsonBytes } from '../../../../daemon/lib/tail/rows.ts';
import { conversationSource, type ConversationSourceDeps } from '../../../../daemon/lib/tail/source.ts';
import { fakeTail, record } from './support.ts';

const ID = 'conversation:f1';
const REQUEST = {} as ApiRequest;

const sourceOver = (held: ReturnType<typeof fakeTail>, mayRead: ConversationSourceDeps['mayRead'] = () => true) =>
  conversationSource({ tail: ferret => (ferret === 'f1' ? held.tail : undefined), mayRead });

const rowIds = (records: readonly SyncRecord[] | undefined): unknown[] =>
  (records ?? []).flatMap(({ change }) =>
    change.op === 'append' ? change.items.map(item => (item as { id: string }).id) : [],
  );

describe('conversationSource', () => {
  test('serves the kind `conversation`', () => {
    expect(sourceOver(fakeTail()).kind).toBe('conversation');
  });

  test('a caller sees an object only when it exists and they may read the ferret', () => {
    const asked: string[] = [];
    const source = sourceOver(fakeTail(), ferret => {
      asked.push(ferret);
      return true;
    });

    expect(source.allows(ID, REQUEST)).toBe(true);
    expect(source.allows('conversation:gone', REQUEST)).toBe(false);
    expect(asked).toEqual(['f1', 'gone']);
    expect(sourceOver(fakeTail(), () => false).allows(ID, REQUEST)).toBe(false);
  });

  test('the head is the newest record, epoch 0 while nothing is held, and nothing for no tail', () => {
    expect(sourceOver(fakeTail([record(1), record(2)])).head(ID)).toEqual({ epoch: 1, seq: 2 });
    expect(sourceOver(fakeTail()).head(ID)).toEqual({ epoch: 0, seq: 0 });
    expect(sourceOver(fakeTail()).head('conversation:gone')).toBeUndefined();
  });

  test('while the Tail host is down an empty tail is no conversation, never an empty one; rows already held stay', () => {
    const host = { is: false, listeners: new Set<() => void>() };
    const over = (held: ReturnType<typeof fakeTail>) =>
      conversationSource({
        tail: () => held.tail,
        mayRead: () => true,
        host: {
          down: () => host.is,
          onDown: listener => {
            host.listeners.add(listener);
            return () => void host.listeners.delete(listener);
          },
        },
      });
    const [empty, kept] = [over(fakeTail()), over(fakeTail([record(1)]))];
    const heard: SyncRecord[] = [];
    const cancels = [empty.follow(ID, each => heard.push(each)), kept.follow(ID, each => heard.push(each))];

    host.is = true;
    for (const listener of host.listeners) listener();

    // Only the empty one is told, by a version that is not the next one: its follower asks for a page and there is none.
    expect(heard.map(each => each.version)).toEqual([{ epoch: 0, seq: 2 }]);
    expect([empty.allows(ID, REQUEST), empty.head(ID), empty.snapshot(ID, 100)]).toEqual([false, undefined, undefined]);
    expect(kept.head(ID)).toEqual({ epoch: 1, seq: 1 });
    for (const cancel of cancels) cancel();
    expect(host.listeners.size).toBe(0);
    host.is = false;
    expect(empty.snapshot(ID, 100)).toEqual({ version: { epoch: 0, seq: 0 }, page: [], more: false });
  });

  test('resumes after a version with one append per record, at most the limit', () => {
    const source = sourceOver(fakeTail([record(1), record(2), record(3), record(4)]));

    const records = source.since(ID, { epoch: 1, seq: 1 }, 2);

    expect(records?.map(each => each.version.seq)).toEqual([2, 3]);
    expect(rowIds(records)).toEqual(['r2', 'r3']);
    expect(source.since(ID, { epoch: 1, seq: 4 }, 10)).toEqual([]);
    expect(rowIds(source.since(ID, { epoch: 1, seq: 0 }, 10))).toEqual(['r1', 'r2', 'r3', 'r4']);
  });

  test('refuses a resume it cannot honour without a hole', () => {
    const source = sourceOver(fakeTail([record(5), record(6)]));

    expect(source.since(ID, { epoch: 1, seq: 3 }, 10)).toBeUndefined();
    expect(source.since(ID, { epoch: 2, seq: 5 }, 10)).toBeUndefined();
    expect(source.since(ID, { epoch: 1, seq: 7 }, 10)).toBeUndefined();
    expect(sourceOver(fakeTail()).since(ID, { epoch: 1, seq: 1 }, 10)).toBeUndefined();
    expect(source.since('conversation:gone', { epoch: 1, seq: 5 }, 10)).toBeUndefined();
  });

  test('a record shown before adds no row and keeps its version', () => {
    const source = sourceOver(fakeTail([record(1), record(2, { recordId: 'r1' }), record(3)]));

    const records = source.since(ID, { epoch: 1, seq: 0 }, 10);

    expect(records?.map(each => each.version.seq)).toEqual([1, 2, 3]);
    expect(rowIds(records)).toEqual(['r1', 'r3']);
  });

  test('a gap is a row in its place, both when resumed and in a page', () => {
    const hole = record(2, { recordId: 'gap:reconnect:a', kind: 'turn', text: 'gap:reconnect' });
    const source = sourceOver(fakeTail([record(1), hole, record(3)]));

    expect(rowIds(source.since(ID, { epoch: 1, seq: 0 }, 10))).toEqual(['r1', 'gap:reconnect:a', 'r3']);
    const page = source.snapshot(ID, 10_000)?.page as { kind: string }[] | undefined;
    expect(page?.map(row => row.kind)).toEqual(['assistant-text', 'gap', 'assistant-text']);
  });

  test('a page is the newest rows that fit, and says when older ones exist', () => {
    const whole = sourceOver(fakeTail([record(1), record(2)])).snapshot(ID, 10_000);
    const cut = sourceOver(fakeTail([record(1), record(2)])).snapshot(ID, 100);
    const swept = sourceOver(fakeTail([record(7)])).snapshot(ID, 10_000);

    expect(whole).toMatchObject({ version: { epoch: 1, seq: 2 }, more: false });
    expect(cut?.page).toHaveLength(1);
    expect(cut?.more).toBe(true);
    expect(swept?.more).toBe(true);
    expect(sourceOver(fakeTail()).snapshot(ID, 100)).toEqual({ version: { epoch: 0, seq: 0 }, page: [], more: false });
    expect(sourceOver(fakeTail()).snapshot('conversation:gone', 100)).toBeUndefined();
  });

  test('a page honours the room it is given, whatever it is, and a row alone larger than the room is clipped to it', () => {
    const big = record(2, { text: 'x'.repeat(200_000) });
    const source = sourceOver(fakeTail([record(1), big]));

    for (const room of [32_234, 4_000, 300]) {
      const snapshot = source.snapshot(ID, room);
      const page = snapshot?.page as { id: string; clipped?: boolean }[];
      expect(jsonBytes(page)).toBeLessThanOrEqual(room);
      expect(page.at(-1)).toMatchObject({ id: 'r2', clipped: true });
      // At the kernel's page both rows fit; in a smaller room the older one is cut away and the page says so.
      expect(snapshot).toMatchObject({ version: { epoch: 1, seq: 2 }, more: room !== 32_234 });
    }
    // Room for no row at all: an empty page that still says older state exists, never one over the room.
    expect(source.snapshot(ID, 20)).toEqual({ version: { epoch: 1, seq: 2 }, page: [], more: true });
  });

  test('a live row is cut to the same bound as a page row, so a row reads the same either way', () => {
    const big = record(2, { text: 'x'.repeat(200_000) });
    const held = fakeTail([record(1)]);
    const heard: SyncRecord[] = [];
    sourceOver(held).follow(ID, each => heard.push(each));

    held.push(big);

    const change = heard[0]?.change as { items: { text: string; clipped: boolean }[] } | undefined;
    const live = change?.items[0];
    const page = (sourceOver(held).snapshot(ID, 32_234)?.page as { text: string; clipped: boolean }[] | undefined)?.at(
      -1,
    );
    expect(live?.clipped).toBe(true);
    expect(page).toEqual(live as never);
  });

  test('follows live records until cancelled', () => {
    const held = fakeTail([record(1)]);
    const heard: SyncRecord[] = [];

    const cancel = sourceOver(held).follow(ID, each => heard.push(each));
    held.push(record(2));
    held.push(record(3, { recordId: 'r1' }));
    cancel();
    held.push(record(4));

    expect(heard.map(each => each.version.seq)).toEqual([2, 3]);
    expect(rowIds(heard)).toEqual(['r2']);
    expect(held.listeners.size).toBe(0);
  });

  test('a rebuilt tail arrives as records of the new epoch, never as a reset of its own', () => {
    const held = fakeTail([record(1)]);
    const heard: SyncRecord[] = [];
    sourceOver(held).follow(ID, each => heard.push(each));

    held.reset([record(1, { version: { epoch: 2, seq: 1 } })]);

    expect(heard.map(each => each.version)).toEqual([{ epoch: 2, seq: 1 }]);
    expect(rowIds(heard)).toEqual(['r1']);
  });

  test('following a ferret with no tail does nothing', () => {
    const cancel = sourceOver(fakeTail()).follow('conversation:gone', () => {
      throw new Error('never');
    });

    expect(cancel()).toBeUndefined();
  });
});
