/**
 * THE SLOT BROWSERS OFFERS (§5.2: plugin screens offer their own, named `<plugin>.<name>`).
 *
 * `browsers.identity-accounts` — under each browser identity in Settings › Browser › Identities. Which accounts are signed in
 * in an identity is not Browsers' to know (Accounts owns sign-ins and the graph that ties them to an identity; Browsers only
 * owns the identity KEYS), so Browsers OFFERS the slot and mounts whatever an installed plugin contributes: Accounts draws
 * "Signed-in accounts". Neither half imports the other: the slot name and the props below are the whole agreement, so a
 * machine without Accounts shows the identity with no such list. The props are plain data: the identity's key.
 */
export const BROWSER_IDENTITY_ACCOUNTS_SLOT = 'browsers.identity-accounts' as const;

/** What the slot hands its panels, besides the shell's own props: the one identity the row draws. */
export interface BrowserIdentityAccountsSlotProps {
  /** The identity's key (`agent`, `work`): a folder-safe short name. */
  readonly identity: string;
}

/** A narrowing for the panels: the props are untyped at the shell, so the panel checks what it reads. */
export function isBrowserIdentityAccountsSlotProps(props: unknown): props is BrowserIdentityAccountsSlotProps {
  return typeof props === 'object' && props !== null && typeof (props as Record<string, unknown>).identity === 'string';
}
