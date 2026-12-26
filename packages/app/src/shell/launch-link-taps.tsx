import { useEffect } from 'react';
import { useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { useRouter } from '../router/router.tsx';
import type { RouteTable } from '../router/routes.ts';
import { useShell } from './context.tsx';
import type { LaunchInbox, LaunchOpen } from './launch-links.ts';
import type { ShellRuntime } from './runtime.ts';

/**
 * Opens one tapped link inside the running app, the way an ordinary opening of that address would: the fragment goes to the
 * shell's one `AddressTaker` (held for the screen that takes it, or dropped — never written to the address bar or a history
 * entry), then the router moves to the path and query. A different second link does the same again: the last one wins, and
 * a pairing screen already open restarts for it (its arrival count moves) unless an exchange is running there.
 *
 * - A path the app's route table does not know opens nothing, and its fragment is never taken.
 * - Chrome's OWN repeat of the link that started the app (`repeat`) is dropped: the page already has it (and a link with no
 *   fragment would only add a second, equal history entry). A person's tap is never dropped, the same address included: a
 *   second try after a failure must open. A second tap before Connect only redraws the same question, during an exchange it
 *   waits (Access's pair page), after a refusal it opens.
 * - Leaving a page with unsaved changes asks first (`leave`); on Stay the link is dropped and its code never taken.
 */
export function openLaunchLink(
  open: LaunchOpen,
  input: {
    readonly runtime: ShellRuntime;
    readonly routes: Pick<RouteTable, 'parse'>;
    readonly navigate: (to: string) => void;
    readonly leave: (proceed: () => void) => void;
  },
): void {
  if (input.routes.parse(open.pathname).kind === 'not-found') return;
  if (open.repeat === true) return;
  input.leave(() => {
    const staying = input.runtime.address.arrive(open.pathname, open.hash);
    input.navigate(`${open.pathname}${open.search}${staying}`);
  });
}

/** Mounts the launch routing for the app's life, INSIDE the unsaved-changes guard; draws nothing. */
export function LaunchLinks({ inbox }: { readonly inbox: LaunchInbox }) {
  const { runtime, routes } = useShell();
  const { navigate } = useRouter();
  const leave = useAskBeforeLeaving();
  useEffect(
    () => inbox.subscribe(open => openLaunchLink(open, { runtime, routes, navigate, leave })),
    [inbox, runtime, routes, navigate, leave],
  );
  return null;
}
