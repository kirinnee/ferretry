/**
 * WHERE THE LOOPS SCREENS LIVE: this plugin's own addresses (`loops`, `loop/:id`, …). Screens are per daemon, so an address is
 * `/d/<daemon>/<path>`; this half knows no daemon, so it reads the one the address bar is under (the router's own source of truth).
 */
const DAEMON_ADDRESS = /^\/d\/([^/]+)(?:\/|$)/u;

const prefix = (): string => {
  const pathname = (globalThis as { readonly location?: { readonly pathname?: string } }).location?.pathname ?? '';
  const match = DAEMON_ADDRESS.exec(pathname);
  return match === null ? '' : `/d/${match[1] ?? ''}`;
};

const part = (value: string): string => encodeURIComponent(value);

export const loopsPath = (): string => `${prefix()}/loops`;
export const loopPath = (id: string): string => `${prefix()}/loop/${part(id)}`;
export const loopRunsPath = (id: string): string => `${prefix()}/loop-runs/${part(id)}`;
export const loopNewPath = (): string => `${prefix()}/loop-new`;
export const loopEditPath = (id: string): string => `${prefix()}/loop-edit/${part(id)}`;
export const loopSettingsPath = (project: string): string => `${prefix()}/loop-settings/${part(project)}`;

/** In-app navigation without owning the router: push the address and tell the shell's router the location moved. */
export const navigateTo = (to: string): void => {
  const browser = globalThis as unknown as {
    readonly history?: { pushState(state: unknown, title: string, url: string): void };
    readonly dispatchEvent?: (event: unknown) => boolean;
    readonly PopStateEvent?: new (type: string) => unknown;
  };
  browser.history?.pushState(null, '', to);
  if (browser.PopStateEvent !== undefined) browser.dispatchEvent?.(new browser.PopStateEvent('popstate'));
};
