/**
 * WHERE "Open chat" AND "Reply" GO. A ferret's chat is Conversation's `chat` screen under the machine the Pack was read
 * from, so the address is spelled by the shell's route table (`useScreenHref`) and never by this half: a stand-in path
 * once sent every tap to a page the app does not register. `undefined` when the shell has no machine for this client or no
 * installed plugin declares the screen — the caller then says so instead of opening nothing.
 */
import type { ScreenHrefOf } from '@ferretry/app';

export const chatTarget = (href: ScreenHrefOf, daemon: string | undefined, ferret: string): string | undefined =>
  daemon === undefined ? undefined : href(daemon, 'conversation', 'chat', { ferret });
