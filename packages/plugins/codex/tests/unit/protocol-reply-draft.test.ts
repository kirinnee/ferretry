import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { draftPart } from '../../daemon/harness/parts/draft.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduce } from '../../daemon/lib/app-server/view.ts';

const F = 'f1' as FerretId;
const live = new AbortController().signal;
function subject() {
  let view = emptyView;
  let threadId = 'thread-1';
  let channel = 'protocol';
  let enabled = true;
  let ready = true;
  let available = true;
  let broken = false;
  let paneReads = 0;
  let protocolReads = 0;
  const context = {
    kernel: {
      state: {
        read: async () => {
          if (broken) throw new Error('cannot read launch');
          return { ok: true, value: { channel } };
        },
      },
    },
    options: {
      protocol: {
        liveReplies: () => enabled,
        threads: {
          thread: async () => {
            protocolReads += 1;
            return available
              ? {
                  threadId,
                  link: {
                    get state() {
                      return ready ? 'ready' : 'down';
                    },
                  },
                  view: () => view,
                }
              : undefined;
          },
        },
      },
      replyPane: async () => {
        paneReads += 1;
        return { alive: true, dead: false, columns: 100, screen: '› go\n\n• Pane words\n\n› Ask Codex to do anything' };
      },
    },
    rollouts: { replyTurn: async () => ({ turn: 'pane-turn', landed: 0 }) },
  } as unknown as HarnessContext;
  const part = draftPart(context);
  const event = (event: CodexEvent) => {
    view = reduce(view, event);
  };
  const start = (itemId = 'item-1') =>
    event({ type: 'item-started', threadId, turnId: 'turn-1', itemId, itemType: 'agentMessage' });
  const delta = (text: string, itemId = 'item-1') =>
    event({ type: 'agent-delta', threadId, turnId: 'turn-1', itemId, delta: text });
  return {
    draft: (signal = live) => part.replyDraft!(F, signal),
    event,
    start,
    delta,
    thread: (id: string) => {
      threadId = id;
    },
    typed: () => {
      channel = 'typed';
    },
    off: () => {
      enabled = false;
    },
    down: () => {
      ready = false;
    },
    missing: () => {
      available = false;
    },
    broken: () => {
      broken = true;
    },
    reads: () => ({ pane: paneReads, protocol: protocolReads }),
  };
}

describe('Codex protocol reply drafts', () => {
  test('joins deltas with a stable id per item, distinct per item and per thread', async () => {
    const s = subject();
    s.start();
    s.delta('Hello');
    expect(await s.draft()).toEqual({ id: 'thread-1:item-1', turn: 'turn-1', text: 'Hello' });
    s.delta(' world');
    expect(await s.draft()).toEqual({ id: 'thread-1:item-1', turn: 'turn-1', text: 'Hello world' });
    s.start('item-2');
    s.delta('Next', 'item-2');
    expect((await s.draft())?.id).toBe('thread-1:item-2');
    s.thread('thread-2');
    s.start();
    s.delta('Other thread');
    expect((await s.draft())?.id).toBe('thread-2:item-1');
    expect(s.reads().pane).toBe(0);
  });

  test.each(['item', 'turn', 'gap'] as const)('%s ends the draft without replaying pane words', async end => {
    const s = subject();
    s.start();
    s.delta('In progress');
    expect(await s.draft()).toBeDefined();
    if (end === 'item')
      s.event({
        type: 'item-completed',
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'item-1',
        itemType: 'agentMessage',
        text: 'Whole',
      });
    else if (end === 'turn')
      s.event({ type: 'turn-completed', threadId: 'thread-1', turnId: 'turn-1', status: 'completed' });
    else s.event({ type: 'reconnected', threadId: 'thread-1' });
    s.delta('Late');
    expect(await s.draft()).toBeUndefined();
    expect(s.reads().pane).toBe(0);
    s.start('item-2');
    s.delta('After', 'item-2');
    expect((await s.draft())?.id).toBe('thread-1:item-2');
  });

  test('a recorded typed launch keeps the pane draft, regardless of the runtime today', async () => {
    const s = subject();
    s.typed();
    expect(await s.draft()).toEqual({ id: 'pane-turn:0', turn: 'pane-turn', text: 'Pane words' });
    expect(s.reads()).toEqual({ pane: 1, protocol: 0 });
  });

  test('Live replies off and aborted reads offer nothing and do not capture or connect', async () => {
    const s = subject();
    s.start();
    s.delta('Hidden');
    s.off();
    expect(await s.draft()).toBeUndefined();
    const aborted = subject();
    expect(await aborted.draft(AbortSignal.abort())).toBeUndefined();
    expect(s.reads()).toEqual({ pane: 0, protocol: 0 });
    expect(aborted.reads()).toEqual({ pane: 0, protocol: 0 });
  });

  test('no draft before words, without a proved thread, with a failed launch read or while reconnecting', async () => {
    const s = subject();
    expect(await s.draft()).toBeUndefined();
    s.start();
    expect(await s.draft()).toBeUndefined();
    s.delta('Words');
    s.down();
    expect(await s.draft()).toBeUndefined();
    const missing = subject();
    missing.missing();
    expect(await missing.draft()).toBeUndefined();
    const broken = subject();
    broken.broken();
    expect(await broken.draft()).toBeUndefined();
    expect(s.reads().pane + missing.reads().pane + broken.reads().pane).toBe(0);
  });
});
