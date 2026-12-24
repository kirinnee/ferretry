import { useEffect } from 'react';
import { useRouter } from '../router/router.tsx';
import { useShell } from './context.tsx';
import type { LaunchInbox, LaunchOpen } from './launch-links.ts';
import type { RouteTable } from '../router/routes.ts';
import type { ShellRuntime } from './runtime.ts';

/**
 * Opens one tapped link inside the running app, the way an ordinary opening of that address would: the fragment goes to the
 * shell's one `AddressTaker` (held for the screen that takes it, or dropped — never written to the address bar or a history
 * entry), then the router moves to the path and query. A second link simply does the same again: the last one wins, and a
 * pairing screen already open restarts for the new link (its arrival count moves). A path the app's route table does not
 * know opens nothing, and its fragment is never taken (a stranger's address is not a place to go).
 */
function openLaunchLink(
  open: LaunchOpen,
  input: {
    readonly runtime: ShellRuntime;
    readonly routes: Pick<RouteTable, 'parse'>;
    readonly navigate: (to: string) => void;
  },
): void {
  if (input.routes.parse(open.pathname).kind === 'not-found') return;
  const staying = input.runtime.address.arrive(open.pathname, open.hash);
  input.navigate(`${open.pathname}${open.search}${staying}`);
}

/** Mounts the launch routing for the app's life; draws nothing. */
export function LaunchLinks({ inbox }: { readonly inbox: LaunchInbox }) {
  const { runtime, routes } = useShell();
  const { navigate } = useRouter();
  useEffect(
    () => inbox.subscribe(open => openLaunchLink(open, { runtime, routes, navigate })),
    [inbox, runtime, routes, navigate],
  );
  return null;
}
