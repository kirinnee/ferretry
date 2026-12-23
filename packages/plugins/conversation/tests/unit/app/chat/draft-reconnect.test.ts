import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createLiveActivityHub } from '@ferretry/app';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { openLiveFerretStream } from '../../../../app/chat/live-ferret-stream.ts';
import type { HeldDraft } from '../../../../app/chat/reply-draft.ts';

/**
 * A STREAM DROP IS NOT AN END: the words on screen stay through a reconnect, until the new stream says what is being written
 * now, or says nothing for a moment (then the draft ends like any other). Only a refusal takes them away at once.
 */
interface Opened {
  readonly onFrame: (data: string) => void;
  readonly onClose: (reason: string, code?: number) => void;
}
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
let timers: { readonly run: () => void; readonly ms: number; live: boolean }[] = [];
/** Runs the newest live timer of `ms`; false when none waits. */
const fire = (ms: number): boolean => {
  const timer = timers.findLast(held => held.live && held.ms === ms);
  if (timer === undefined) return false;
  timer.live = false;
  timer.run();
  return true;
};
beforeEach(() => {
  timers = [];
  globalThis.setTimeout = ((run: () => void, ms = 0) =>
    timers.push({ run, ms, live: true })) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id?: number) => {
    const timer = id === undefined ? undefined : timers[id - 1];
    if (timer !== undefined) timer.live = false;
  }) as typeof clearTimeout;
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
});

const frame = (draft: Record<string, unknown>): string =>
  JSON.stringify({ kind: 'draft', draft: { sessionId: 'F1', id: 't:0', at: '2026-12-22T18:00:00.000Z', ...draft } });
const idle = JSON.stringify({ kind: 'idle', idleSeconds: 30, scope: { kind: 'session', sessionId: 'F1', after: 1 } });

const chat = () => {
  const opened: Opened[] = [];
  const heard: (HeldDraft | null)[] = [];
  const client = {
    socket: (_key: string, _params: unknown, listeners: Opened) => {
      opened.push(listeners);
      return { send: () => undefined, close: () => undefined };
    },
  } as unknown as PluginClient;
  const close = openLiveFerretStream(client, 'F1', createLiveActivityHub<FerretLiveActivity>(), {
    transcript: () => undefined,
    draft: next => heard.push(next),
  });
  return { opened, heard, close };
};

describe('the live text through a dropped stream', () => {
  test('stays on screen, and the new stream goes on with it: never a moment without it', () => {
    const { opened, heard } = chat();
    opened[0]?.onFrame(frame({ from: 0, text: 'The folder holds' }));
    opened[0]?.onClose('gone', 1006);
    expect(fire(5_000)).toBe(true);
    opened[1]?.onFrame(idle);
    opened[1]?.onFrame(frame({ from: 0, text: 'The folder holds nine repos.' }));
    expect(fire(2_000)).toBe(false);
    // Grew, dropped (the same words, marked), grew on.
    expect(heard.map(draft => [draft?.text, draft?.dropped])).toEqual([
      ['The folder holds', undefined],
      ['The folder holds', true],
      ['The folder holds nine repos.', undefined],
    ]);
    expect(heard.every(draft => draft?.ended === undefined)).toBe(true);
  });

  test('ends when the new stream is up and names no draft: the reply finished while the stream was away', () => {
    const { opened, heard } = chat();
    opened[0]?.onFrame(frame({ from: 0, text: 'The folder holds' }));
    opened[0]?.onClose('gone', 1006);
    fire(5_000);
    expect(fire(2_000)).toBe(false);
    opened[1]?.onFrame(idle);
    expect(fire(2_000)).toBe(true);
    expect(heard).toHaveLength(3);
    // Still marked as dropped: its words may not be whole.
    expect(heard[2]).toMatchObject({ id: 't:0', text: 'The folder holds', ended: true, dropped: true });
  });

  test('a second drop before the new stream spoke keeps it too, and closing the chat leaves no timer', () => {
    const { opened, heard, close } = chat();
    opened[0]?.onFrame(frame({ from: 0, text: 'The folder holds' }));
    opened[0]?.onClose('gone', 1006);
    fire(5_000);
    opened[1]?.onFrame(idle);
    opened[1]?.onClose('gone', 1006);
    expect(fire(2_000)).toBe(false);
    fire(5_000);
    opened[2]?.onFrame(idle);
    close();
    expect(timers.some(timer => timer.live)).toBe(false);
    expect(heard.every(draft => draft?.text === 'The folder holds' && draft.ended === undefined)).toBe(true);
  });

  test('a refusal takes it away at once', () => {
    const { opened, heard } = chat();
    opened[0]?.onFrame(frame({ from: 0, text: 'The folder holds' }));
    opened[0]?.onClose('refused', 4403);
    expect(heard.at(-1)).toBeNull();
    expect(fire(5_000)).toBe(false);
  });
});
