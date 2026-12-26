import { daemonSettingsHref } from '@ferretry/app';
import { RouteLink, useChangeAuthority } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { REMOTE_BROWSER_COVER_BUTTON } from './remote-browser-cover.tsx';

/** What the panel says when the daemon answered that THIS computer has no Chrome (its own code, never read out of the words). */
export const NO_CHROME_TITLE = 'There is no Chrome on this computer';
export const NO_CHROME_BODY = 'Open Settings, Computer tools. It installs Chrome for you, or shows the line to run.';
/** A device that may not install is told so, and offered no button that would only refuse. */
export const NO_CHROME_BODY_LIMITED = 'This device may not install it. Ask the person who owns this computer.';

/**
 * The cover for a browser that could not start for want of Chrome. The button goes to Settings, Computer tools of exactly the
 * computer this page belongs to, and only a device with the right to install sees it (the tools page's own right: `fleet.configure`).
 */
export function NoChromeCover({ daemonId, client }: { readonly daemonId: string; readonly client: PluginClient }) {
  const authority = useChangeAuthority(client);
  const mayInstall = authority?.kind === 'open' || authority?.kind === 'step-up';
  return (
    <>
      <p className="mb-0 mt-3 text-ui font-medium text-fg">{NO_CHROME_TITLE}</p>
      <p className="mb-0 mt-1 text-meta leading-base text-muted">
        {mayInstall ? NO_CHROME_BODY : NO_CHROME_BODY_LIMITED}
      </p>
      {mayInstall && (
        <RouteLink
          to={daemonSettingsHref(daemonId, 'onboarding', 'tools')}
          className={`${REMOTE_BROWSER_COVER_BUTTON} inline-flex items-center justify-center no-underline`}
          data-no-chrome-button=""
        >
          Open Computer tools
        </RouteLink>
      )}
    </>
  );
}
