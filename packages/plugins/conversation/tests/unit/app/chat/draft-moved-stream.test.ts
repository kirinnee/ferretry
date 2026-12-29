import { expect, test } from 'bun:test';
import { createLiveActivityHub } from '@ferretry/app';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { openLiveFerretStream } from '../../../../app/chat/live-ferret-stream.ts';
import type { HeldDraft } from '../../../../app/chat/reply-draft.ts';

/**
 * The page moves to a better way while a reply is being written: the stream asks to go along (`moves`), its `onOpen` comes
 * again, and the words on screen stay without a mark, because nothing was missed.
 */
const stream = () => {
  const held: { listeners?: { moves?: true; onOpen: () => void; onFrame: (data: string) => void } } = {};
  const heard: (HeldDraft | null)[] = [];
  let opened = 0;
  const client = {
    socket: (_key: string, _params: unknown, listeners: NonNullable<typeof held.listeners>) => {
      opened += 1;
      held.listeners = listeners;
      return { send: () => undefined, close: () => undefined };
    },
  } as unknown as PluginClient;
  const close = openLiveFerretStream(client, 'F1', createLiveActivityHub<FerretLiveActivity>(), {
    transcript: () => undefined,
    draft: next => heard.push(next),
  });
  if (held.listeners === undefined) throw new Error('no stream was opened');
  return { ...held.listeners, heard, close, opened: () => opened };
};
const draft = (text: string): string =>
  JSON.stringify({
    kind: 'draft',
    draft: { sessionId: 'F1', id: 't:0', at: '2026-12-22T18:00:00.000Z', from: 0, text },
  });
const idle = JSON.stringify({ kind: 'idle', idleSeconds: 30, scope: { kind: 'session', sessionId: 'F1', after: 1 } });

test('the text on screen goes on over the new way, never marked and never dialled again', async () => {
  const s = stream();
  expect(s.moves).toBe(true);
  s.onOpen();
  s.onFrame(draft('The folder'));
  s.onOpen();
  s.onFrame(idle);
  s.onFrame(draft('The folder holds nine repos.'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(s.heard.map(each => [each?.text, each?.dropped, each?.ended])).toEqual([
    ['The folder', undefined, undefined],
    ['The folder holds nine repos.', undefined, undefined],
  ]);
  expect(s.opened()).toBe(1);
  s.close();
});
