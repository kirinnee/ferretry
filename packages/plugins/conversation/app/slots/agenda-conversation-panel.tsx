/**
 * THE OPEN ASK'S CONVERSATION (`panels['agenda-conversation']`, slot `agenda.conversation`, Agenda's contract/slots.ts,
 * lead decision Q9). Agenda's ask page hands `{ ferret, ask }`; this draws that ferret's conversation and composer under
 * the ask, as today's ask page did — the conversation ALONE (`embedded`): not the ferret's toolbar or side panels
 * (terminals, browser, files, Warden…), so viewing an item opens no terminal and asks for no passkey. Conversation imports nothing of Agenda's (Agenda already uses Conversation), so the
 * two props are narrowed here.
 *
 * OVER ITS OWN FERRET'S CHAT the box is drawn at the foot of that chat, in the place the chat lends (`item-box.ts`), so the page has one message box.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChatScreen } from '../chat/chat-screen.tsx';
import { beforePlaceGoes, itemBoxKey, nameItemBox, setBoxTo, takeItemBox, useItemBox } from '../chat/item-box.ts';
import type { AskReply } from '../chat/session-chat-page.tsx';
import { useOverItsChat } from '../composer/item-sign.tsx';
import { useConversationDaemon } from '../client.ts';
import { moveBox } from './moved-box.ts';

/**
 * What the slot's page hands its panels: the ferret whose conversation it is, and the ask open above it — and, when the
 * page keeps track of replies, what to tell it (a receipt when a message about the ask was accepted) and the words of a
 * reply it took back.
 */
export interface AgendaConversationProps {
  readonly ferret: string;
  readonly ask: string;
  /** What the ask is about, for the chip on the message box. */
  readonly topic?: string;
  readonly onReplied?: AskReply['onReplied'];
  readonly restore?: string;
  readonly onRestored?: () => void;
  readonly answerForm?: () => void;
  readonly formChanges?: number;
  /** What the item's own fields hold: the arrow sends them with the words. */
  readonly fields?: 'empty' | 'before' | 'filled';
  /** What the empty box says in grey in place of its own line. */
  readonly says?: string;
  /** Told whether the box can take words now (not under an unread or moved ferret). */
  readonly onUsable?: (usable: boolean) => void;
  /** Told the words in the box, at first and on every change. */
  readonly onDraft?: (words: string) => void;
  /** Bumped when a part of the ask is asked about: the chip is back. */
  readonly asked?: number;
  /** Who gets an answer pressed on the ask: this ferret or the plugin that raised it. Absent: it has no button to press. */
  readonly answersGoTo?: 'ferret' | 'plugin';
  /** The ask is closed: the box says "Reply to <ferret>". */
  readonly closed?: true;
  /** The tasks the ask is about. */
  readonly tasks?: readonly string[];
  /** The ask is the yes to the plan of its one task. */
  readonly yes?: true;
}

export function isAgendaConversationProps(props: unknown): props is AgendaConversationProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return typeof candidate['ferret'] === 'string' && typeof candidate['ask'] === 'string';
}

/** The place of the box at the foot of the item's own chat, and what goes with it; nothing where the item stands over another page. */
function useOneBox({ ferret, ask, topic, asked }: AgendaConversationProps) {
  const daemon = useConversationDaemon() ?? '';
  const key = itemBoxKey(daemon, ferret);
  const box = useItemBox(key);
  const place = useOverItsChat(daemon, ferret) ? box.place : undefined;
  const here = place !== undefined;
  const title = typeof topic === 'string' && topic.trim() !== '' ? topic : `^${ask}`;
  useLayoutEffect(() => (here ? takeItemBox(key, ask) : undefined), [here, key, ask]);
  useLayoutEffect(() => {
    if (here) nameItemBox(key, ask, title);
  }, [here, key, ask, title]);
  // A part of the item was asked about: the question stands in the item's box, so that one comes back.
  const last = useRef(asked);
  useEffect(() => {
    if (last.current === asked) return;
    last.current = asked;
    setBoxTo(key, 'item');
  }, [asked, key]);
  // The box moves in once the chat has opened that place for it (an element that is still inert would take the caret away).
  const open = here && box.item?.id === ask;
  const away = open && box.to === 'chat';
  return useMemo(
    () =>
      place === undefined || !open
        ? undefined
        : { key, place, oneBox: { away, toChat: () => setBoxTo(key, 'chat'), toItem: () => setBoxTo(key, 'item') } },
    [place, open, away, key],
  );
}

export function AgendaConversationPanel(props: PanelProps): ReactNode {
  if (!isAgendaConversationProps(props) || props.ferret.trim() === '') return null;
  // A box per item: the words of the one before are kept with it the moment the next one comes.
  return <ItemConversation key={props.ask} {...props} />;
}

function ItemConversation(props: AgendaConversationProps): ReactNode {
  const shared = useOneBox(props);
  // ONE ELEMENT OF ITS OWN, moved between the two places and never drawn anew: the place at the foot of the chat may come (a link opened cold, the chat
  // is still being read) or go while the person writes, speaks or sends a file up.
  const [own] = useState(() => {
    const element = document.createElement('div');
    element.className = 'fy-item-box__own';
    return element;
  });
  const under = useRef<HTMLDivElement | null>(null);
  // On the page from the first drawing on: what is drawn in it measures itself before the effect below runs (a plain box with five kept lines).
  const stand = useCallback(
    (element: HTMLDivElement | null): void => {
      under.current = element;
      if (element !== null && !own.isConnected) element.append(own);
    },
    [own],
  );
  const place = shared?.place;
  const key = shared?.key;
  useLayoutEffect(() => {
    const home = under.current;
    const to = place ?? home;
    if (to !== null) moveBox(own, to);
    return key === undefined || home === null ? undefined : beforePlaceGoes(key, () => moveBox(own, home));
  }, [own, place, key]);
  useLayoutEffect(() => () => own.remove(), [own]);
  const {
    ask,
    topic,
    onReplied,
    restore,
    onRestored,
    answerForm,
    formChanges,
    onUsable,
    onDraft,
    asked,
    answersGoTo,
    closed,
    fields,
    says,
    tasks,
    yes,
  } = props;
  const screen = (
    <ChatScreen
      ask={{
        id: ask,
        ...(typeof topic === 'string' ? { topic } : {}),
        ...(typeof onReplied === 'function' ? { onReplied } : {}),
        ...(typeof restore === 'string' ? { restore } : {}),
        ...(typeof onRestored === 'function' ? { onRestored } : {}),
        ...(typeof answerForm === 'function' ? { answerForm } : {}),
        ...(typeof formChanges === 'number' ? { formChanges } : {}),
        ...(fields === 'empty' || fields === 'before' || fields === 'filled' ? { fields } : {}),
        ...(typeof says === 'string' && says !== '' ? { says } : {}),
        ...(typeof onUsable === 'function' ? { onUsable } : {}),
        ...(typeof onDraft === 'function' ? { onDraft } : {}),
        ...(typeof asked === 'number' ? { asked } : {}),
        ...(answersGoTo === 'ferret' || answersGoTo === 'plugin' ? { answersGoTo } : {}),
        ...(closed === true ? { closed } : {}),
        ...(Array.isArray(tasks) ? { tasks } : {}),
        ...(yes === true ? { yes } : {}),
        ...(shared === undefined ? {} : { oneBox: shared.oneBox }),
      }}
      embedded
      params={{ ferret: props.ferret }}
    />
  );
  return (
    <>
      <div className="fy-item-box__own" ref={stand} />
      {createPortal(screen, own)}
    </>
  );
}
