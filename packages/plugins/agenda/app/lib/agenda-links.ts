/**
 * WHERE AN AGENDA ROW LINKS TO, spelled by the shell's route table (`useScreenHref`) so this half hard-codes no other
 * plugin's screen: a ferret's chat is Conversation's `chat` screen, a card is Board's `card` screen, and the Agenda
 * page is this half's own. A screen no installed plugin declares answers the Agenda's own ask page (for a chat) or
 * nothing (for a card), so a link never points at a page that is not there. An ask's own page is this half's
 * (`agendaAskPath`).
 */

import { useMemo } from 'react';
import { daemonHomeHref, useScreenHref } from '../shell.ts';

/** A machine's Agenda page (the manifest's daemon-relative `agenda` screen). */
const agendaPagePath = (daemonId: string): string => `${daemonHomeHref(daemonId)}/agenda`;

/** What an ask's address carries when its ferret's chat opened it. */
const FROM_CHAT = 'from=chat';
export const openedFromChat = (search: string): boolean => new URLSearchParams(search).get('from') === 'chat';

export interface AgendaLinks {
  /** A ferret's chat; the Agenda page when Conversation is not installed. */
  readonly chat: (daemonId: string, ferret: string) => string;
  /** The core Requests page of a machine: where a Request stands (an old `?place=requests` link leads here). */
  readonly requests: (daemonId: string) => string;
  /** The Agenda page of a machine. */
  readonly agenda: (daemonId: string) => string;
  /** One ask's page. */
  readonly ask: (daemonId: string, ferret: string, ask: string) => string;
  /** One ask's page opened from its ferret's chat: its X goes back to that chat ({@link openedFromChat}). */
  readonly askInChat: (daemonId: string, ferret: string, ask: string) => string;
  /** A card's page, when Board is installed. */
  readonly card: (daemonId: string, id: string) => string | undefined;
}

export const useAgendaLinks = (): AgendaLinks => {
  const href = useScreenHref();
  return useMemo(() => agendaLinks(href), [href]);
};

/** The links over one route table (`useScreenHref`'s answer). */
const agendaLinks = (href: ReturnType<typeof useScreenHref>): AgendaLinks => {
  const ask = (daemonId: string, ferret: string, id: string): string =>
    href(daemonId, 'agenda', 'agenda-ask', { ferret, ask: id }) ??
    `${agendaPagePath(daemonId)}/${encodeURIComponent(ferret)}/${encodeURIComponent(id)}`;
  return {
    chat: (daemonId, ferret) => href(daemonId, 'conversation', 'chat', { ferret }) ?? agendaPagePath(daemonId),
    requests: daemonId => href(daemonId, 'asks', 'asks') ?? `${daemonHomeHref(daemonId)}/asks`,
    agenda: daemonId => href(daemonId, 'agenda', 'agenda') ?? agendaPagePath(daemonId),
    ask,
    askInChat: (daemonId, ferret, id) => `${ask(daemonId, ferret, id)}?${FROM_CHAT}`,
    card: (daemonId, id) => href(daemonId, 'board', 'card', { id }),
  };
};
