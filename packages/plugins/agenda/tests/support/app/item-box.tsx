/** The page of item `A1` with a message box under it: a stand-in that registers itself as Conversation's composer does, files included. */

import {
  type ComposerExtras,
  type DaemonFerretScope,
  registerComposerQuoteTarget,
  type ReplaceDraftOptions,
} from '@ferretry/app';
import { interact, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { type ReactNode, useEffect } from 'react';
import { AskPage } from '../../../app/features/agenda/ask-page.tsx';
import { AGENDA_CONVERSATION_SLOT } from '../../../contract/index.ts';
import { spin, type tableOf } from './agenda-mount.tsx';

export const FERRET = 'ferret-1';

interface ItemBox {
  draft: string;
  /** When its words were begun on this page; nothing for a draft that was there before. */
  begunAt?: number;
  /** Files or a place stand in it, and what it says of them. */
  more: boolean;
  extras: ComposerExtras;
  /** What the last words that were put into it came with. */
  options: ReplaceDraftOptions | undefined;
  /** What it sent as his message about the item, beside an answer. */
  readonly messages: string[];
  /** The box its words went on in when the page closed. */
  wentOnIn: DaemonFerretScope | undefined;
  props: Record<string, unknown>;
}

export const openWithBox = async (
  table: ReturnType<typeof tableOf>,
  usable = true,
  /** What is drawn in place of the item's plain page: the page with a way on, or the deck. */
  view: ReactNode = <AskPage ask="A1" onBack={() => undefined} runtime={table.runtime} />,
) => {
  const box: ItemBox = {
    draft: '',
    more: false,
    extras: { words: '' },
    options: undefined,
    messages: [],
    wentOnIn: undefined,
    props: {},
  };
  const say = (words: string): void => (box.props.onDraft as ((said: string) => void) | undefined)?.(words);
  const release = registerComposerQuoteTarget({
    daemonId: table.runtime.connection.daemonId,
    ferretId: FERRET,
    item: 'A1',
    draft: () => box.draft,
    begunAt: () => box.begunAt,
    holdsMore: () => box.more,
    extras: () => box.extras,
    clearExtras: () => {
      box.more = false;
    },
    messageWith: () => {
      const words = box.draft;
      return () => {
        box.messages.push(words);
        box.draft = '';
        box.more = false;
      };
    },
    goOnIn: scope => {
      box.wentOnIn = scope;
    },
    replaceDraft: (next, options) => {
      box.draft = next;
      box.options = options;
      say(next);
    },
  });
  const panel = { plugin: 'conversation', id: 'agenda-conversation', order: 1 };
  const Box = (props: Record<string, unknown>) => {
    box.props = props;
    const { onUsable } = props as { onUsable: (now: boolean) => void };
    useEffect(() => onUsable(usable), [onUsable]);
    return <div data-stand-in-composer="" />;
  };
  const shell = {
    runtime: {
      surfaces: [{ id: 'conversation', manifest: { ui: { renderers: [] } } }],
      uiHidden: () => false,
      appHook: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({ kind: 'ready', renderers: {}, panels: { [panel.id]: Box } }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: (slot: string) => (slot === AGENDA_CONVERSATION_SLOT ? [panel] : []), named: () => undefined },
  } as never;
  const mounted = await mount(
    <ShellContext.Provider value={shell}>
      <RouterProvider>{view}</RouterProvider>
    </ShellContext.Provider>,
  );
  await spin();
  return {
    mounted,
    release,
    root: mounted.container,
    box,
    posts: () => table.world.daemon.asked.filter(each => each.route.startsWith('POST ')),
    /** He types, or his device brings a saved draft back. */
    type: async (words: string) =>
      await interact(() => {
        box.draft = words;
        say(words);
      }),
    /** The arrow of the message box. */
    send: () => (box.props.answerForm as () => void)(),
  };
};
