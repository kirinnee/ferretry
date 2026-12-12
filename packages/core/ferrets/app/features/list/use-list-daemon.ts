/**
 * THE MACHINE THE LIST IS DRAWN FOR. The shell sets it around every plugin view (`useViewPlace`), and it is the machine the
 * list belongs to: the phone's drawer draws this list for the selected machine on pages that have no `/d/<daemon>/` in
 * their address (the Daemons page, device Settings). Without a place (a bare harness) the address names it, as it did.
 */
import { useOptionalRouter, useViewPlace } from '@ferretry/app';
import { daemonOfRoute } from '../header/header-paths.ts';

export function useListDaemon(): string | undefined {
  const router = useOptionalRouter();
  const place = useViewPlace();
  return place?.daemon ?? (router === null ? undefined : daemonOfRoute(router.route));
}
