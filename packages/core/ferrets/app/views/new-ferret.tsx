/**
 * The new-ferret screen (`/d/<daemon>/new`): the page, bound to the shell's router. The page itself takes its daemon,
 * its client and its navigation as plain props (`features/new-ferret/new-ferret-page.tsx`), so a test mounts it without a shell.
 *
 * The runtime field is the slot `ferrets.new-ferret-account` (contract/slots.ts): whichever plugin contributes a panel
 * there draws the picker (Runtimes does); with none, the page types the runtime itself.
 */

import { useRouter } from '@ferretry/app';
import { useEffect, useState } from 'react';
import { newFerretHandoff } from '../../contract/new-ferret-handoff.ts';
import { NEW_FERRET_CONTINUE_QUERY } from '../../contract/slots/new-ferret-continue.slot.ts';
import type { AppComponent, ScreenProps } from '@ferretry/kernel/manifest';
import { NewFerretPage } from '../features/new-ferret/new-ferret-page.tsx';
import type { LiveFerretsClient } from '../lib/client.ts';

/** The runtime a Launch button named: `?agent=` on this page's address. Absent or blank means no hint. */
export const initialAgentOf = (search: string): string | undefined => {
  const agent = new URLSearchParams(search).get('agent')?.trim();
  return agent === undefined || agent === '' ? undefined : agent;
};

/** The folder a project's "Start a ferret here" named: `?folder=` on this page's address. A PREFILL only: the start still goes through the daemon's fence. Absent or blank means none. */
export const initialFolderOf = (search: string): string | undefined => {
  const folder = new URLSearchParams(search).get('folder');
  return folder === null || folder.trim() === '' ? undefined : folder;
};

/** Whether the address asks for the "Continue a past conversation" section open (`?continue=1`, see `newFerretContinueHref`). */
export const initialContinueOf = (search: string): boolean =>
  new URLSearchParams(search).get(NEW_FERRET_CONTINUE_QUERY) === '1';

export function createNewFerretScreen(client: LiveFerretsClient): AppComponent<ScreenProps> {
  return function NewFerretScreen() {
    const { route, navigate, back, entryKey } = useRouter();
    const machine = route.kind === 'screen' ? route.daemon : undefined;
    // Words another page handed over for this ferret (never read from the address). Read once, then dropped.
    const [initialPrompt] = useState(() => (machine === undefined ? undefined : newFerretHandoff.peek(machine)));
    const [initialTask] = useState(() => (machine === undefined ? undefined : newFerretHandoff.peekTask(machine)));
    useEffect(() => newFerretHandoff.clear(), []);
    // A per-daemon screen is always routed with its daemon; a route without one has nothing to start a ferret on.
    if (route.kind !== 'screen' || route.daemon === undefined) return null;
    const initialAgent = initialAgentOf(globalThis.location?.search ?? '');
    const initialFolder = initialFolderOf(globalThis.location?.search ?? '');
    const initialContinue = initialContinueOf(globalThis.location?.search ?? '');
    return (
      <NewFerretPage
        client={client}
        daemon={route.daemon}
        entry={entryKey}
        onBack={back}
        onNavigate={path => navigate(path)}
        {...(initialAgent === undefined ? {} : { initialAgent })}
        {...(initialFolder === undefined ? {} : { initialFolder })}
        {...(initialPrompt === undefined ? {} : { initialPrompt })}
        {...(initialTask === undefined ? {} : { initialTask })}
        {...(initialContinue ? { initialContinue } : {})}
      />
    );
  };
}
