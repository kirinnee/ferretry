/**
 * A read a person PRESSED for (A555 r7, PR 2057): a "Try again" / "Retry" that runs a governed read again is the
 * person's own act, so it is sent with `quiet: false` and asks for its passkey at once, even after a Cancel. The page's
 * own reads (a panel opening, a poll) stay unmarked and never open the prompt. Every retry button marks its read with
 * this one helper: `client.call(route, { ...readPress(pressed) })`.
 */

/** What a read says of who caused it: `false` a person's press, `true` a poll (it never prompts), nothing the page itself. */
export interface ReadPress {
  readonly quiet?: boolean;
}

/** `{ quiet: false }` for a read a person pressed for, `{}` for one the page made by itself. */
export const readPress = (pressed: boolean): ReadPress => (pressed ? { quiet: false } : {});
