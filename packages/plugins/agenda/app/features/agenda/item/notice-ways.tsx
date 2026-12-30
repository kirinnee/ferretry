/**
 * THE WAY TO THE PAGE OF SETTINGS AN ITEM OF THE PROGRAM IS ABOUT, standing BESIDE its words and never read out of them: a link written in a text is
 * dropped on purpose (a ferret's words may not walk the owner about in the app), so a program's item says its pages in plain words, and here the item page
 * gives the way. Which pages is decided by who raised the item (`waysOf` in `ask-renderers.tsx`: a row's raiser is the plugin's own, no ferret can write
 * it) and by its key, never by its text. A plain link of the app, for THIS computer: the shell takes the press as a step of the router (and asks about
 * words typed and not sent), Ctrl or Cmd still gives a new tab, Back brings the item.
 */
import { daemonSettingsHref, RouteLink } from '../../../shell.ts';
import type { WayPage } from '../ask-renderers.tsx';
import './notice-ways.css';

const WAYS: Readonly<Record<WayPage, { readonly words: string; readonly to: (daemon: string) => string }>> = {
  logins: { words: 'Open Settings › Logins', to: daemon => daemonSettingsHref(daemon, 'logins', 'logins') },
  warden: { words: 'Open Settings › Warden', to: daemon => daemonSettingsHref(daemon, 'warden') },
};

export function NoticeWays({
  daemon,
  pages,
  onFollow,
}: {
  readonly daemon: string;
  readonly pages: readonly WayPage[];
  /** Called on a plain press, before the app steps to the page (the Requests window puts itself off so the page stays in sight). */
  readonly onFollow?: (() => void) | undefined;
}) {
  if (pages.length === 0) return null;
  return (
    <p className="fy-notice-ways" data-notice-ways="">
      {pages.map(page => (
        <RouteLink
          className="kt-btn fy-notice-ways__link"
          data-notice-way={page}
          key={page}
          onClick={onFollow}
          to={WAYS[page].to(daemon)}
        >
          {WAYS[page].words}
        </RouteLink>
      ))}
    </p>
  );
}
