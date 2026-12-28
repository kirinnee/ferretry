import { daemonHomeHref } from '@ferretry/app';

/**
 * The link to the New session form with this runtime picked, by its wrapper. A hint only: the form decides.
 *
 * The address is Ferrets' `new-ferret` screen (`new`, per daemon), which reads `?agent=`. One place, so the list's page and the end of
 * Add ("Start a ferret") send a person to the same form.
 */
export const launchHref = (daemon: string | null, wrapper: string): string =>
  `${daemon === null ? '' : daemonHomeHref(daemon)}/new?agent=${encodeURIComponent(wrapper)}`;
