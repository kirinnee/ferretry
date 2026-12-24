/**
 * A HELD CHANGE (lizzette, 2026-12-23: "a held change is opened, never answered here"). The kernel raises one agenda item for every
 * configuration edit it holds; by its own words that item's Allow and Refuse change nothing, so no page, row or deck offers them.
 * The one button is "Open in Settings", which opens the card in Settings › Files of that machine.
 *
 * It is told by WHO RAISED IT and its raise key's prefix (kernel's `config-held:`), never by its title. A list row carries the raiser
 * only (the kernel raises nothing else a row could be mistaken for); a page also has the raise key and checks it.
 */
import { daemonSettingsHref } from '../shell.ts';

/** The plugin that raises held-change items. */
const HELD_RAISER = 'kernel';
/** Every held-change raise key starts with this (kernel/host/config/held-requests.ts `HELD_KEY_PREFIX`). */
const HELD_KEY_PREFIX = 'config-held:';

/** One pure answer for the page, the rows and the deck. */
export const isHeldChange = (ask: {
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | undefined;
}): boolean => ask.raiser === HELD_RAISER && (ask.raiseKey === undefined || ask.raiseKey.startsWith(HELD_KEY_PREFIX));

/** What the one button says. */
export const OPEN_HELD_LABEL = 'Open in Settings';

/** Where it goes: Settings › Files of that machine. */
export const heldChangeHref = (daemon: string): string => daemonSettingsHref(daemon, 'kernel', 'files');
