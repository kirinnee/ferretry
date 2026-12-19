/**
 * Where a push or a link names an ask, RELATIVE TO THE MACHINE'S OWN PAGES. Split from agenda.ts (which a PR may not grow past its
 * declared size): one concern, the paths, in one small file.
 */
import type { AgendaId } from './agenda.ts';

/** The query parameter a conversation link names an ask by: `?ask=A3` (the one spelling; pushes write it too). */
export const ASK_LINK_PARAMETER = 'ask';

/**
 * Where a push about a conversation opens, RELATIVE TO THE MACHINE'S OWN PAGES: the daemon names the ferret, and the
 * browser's per-machine push worker puts it under that machine; the daemon never names an origin for itself. A push
 * with no item to point at opens here.
 */
export const sessionNotificationPath = (sessionId: string): string => `/ferrets/${encodeURIComponent(sessionId)}/chat`;

/**
 * Where a REQUEST's notification opens (an ask of kind `input`, or an approve-on-phone card): the machine's own home, with
 * the Requests modal open on that ask (`/?ask=A3`, relative to the machine). Never the ferret's chat: the owner answers
 * a Request in the modal and must not have to hunt for it.
 */
export const requestNotificationPath = (id: AgendaId): string => `/?${ASK_LINK_PARAMETER}=${encodeURIComponent(id)}`;

/** Where an Agenda notification opens: the ferret's chat, AT the ask (`/ferrets/<ferret>/chat?ask=A3`). */
export const agendaNotificationPath = (sessionId: string, id: AgendaId): string =>
  `${sessionNotificationPath(sessionId)}?${ASK_LINK_PARAMETER}=${encodeURIComponent(id)}`;
