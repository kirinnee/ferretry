/**
 * Which relay directory this daemon discovers its hosted rendezvous and tunnel from (`kernel.relayDirectory`).
 *
 * The host reads the operator / CI switch `FY_RELAY_DIRECTORY_ORIGIN` ONCE at boot, so a plugin never reads the
 * environment and no second place can disagree with it:
 * - `hosted`: the switch is unset or blank, so the build's own hosted directory is asked;
 * - `off`: the switch is `off`, so NO directory is asked and no tunnel service either (the daemon is direct-only);
 * - `origin`: the switch names another directory (a fork, or a suite's stub such as `http://127.0.0.1:9`).
 */
export type RelayDirectoryChoice =
  | { readonly kind: 'hosted' }
  | { readonly kind: 'off' }
  | { readonly kind: 'origin'; readonly origin: string };
