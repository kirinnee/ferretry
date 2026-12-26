import { useEffect, useRef } from 'react';
import { useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { overlayOf } from './overlay-layers.tsx';
import type { RouteTable } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { useShell } from './context.tsx';

/** What a click names: the anchor it landed on and the keys held. A narrow view of `MouseEvent`, so the rule is testable. */
export interface LinkClick {
  readonly defaultPrevented: boolean;
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** The anchor's own say: a new tab, a download, or another page's document is never ours to take over. */
export interface LinkAnchor {
  readonly href: string;
  readonly target: string;
  readonly download: boolean;
  readonly rel: string;
}

/**
 * WHERE A PLAIN CLICK ON A LINK GOES, INSIDE THE APP: the address (path, query and fragment) when the click should be a
 * history step of the shell's router, else `null` and the browser does what it always did.
 *
 * Why this exists: a page reload ends a voice call (the call host is mounted by the shell, and a reload tears the shell down).
 * A plain `<a href="/d/…">` is a reload. Taking EVERY plain click on a same-origin address the route table knows closes the
 * whole class in one place, whoever wrote the link (a reference in chat, a markdown link, a list's "+ New ferret").
 *
 * Left to the browser, on purpose: a click another handler already took, any button but the primary one, any modifier key (a
 * new tab or window), `target` other than the same frame, `download`, another origin, an address the route table does not
 * know (a file the site serves), an address under a machine this browser never paired, and a fragment-only change of the page already on screen (the browser scrolls, nothing reloads).
 */
export const inAppTarget = (
  click: LinkClick,
  anchor: LinkAnchor,
  here: { readonly origin: string; readonly href: string },
  parse: RouteTable['parse'],
  isPaired: (daemon: string) => boolean = () => true,
): string | null => {
  if (click.defaultPrevented || click.button !== 0) return null;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if (anchor.download || (anchor.target !== '' && anchor.target !== '_self')) return null;
  if (anchor.rel.split(/\s+/).includes('external')) return null;
  const url = URL.parse(anchor.href, here.href);
  if (url === null || url.origin !== here.origin) return null;
  const now = new URL(here.href);
  if (url.hash !== '' && url.pathname === now.pathname && url.search === now.search) return null;
  const route = parse(url.pathname);
  if (route.kind === 'not-found') return null;
  // A machine this browser never paired is not ours to open in place: the browser (and the app's own page for it) decides.
  const daemon = 'daemon' in route ? route.daemon : undefined;
  if (daemon !== undefined && !isPaired(daemon)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
};

/**
 * Takes the plain click on an in-app link in the shell's router, with the same "unsaved changes" question every other way out
 * asks. Mounted once, inside the frame's guard. It listens on the document in the bubble phase, so a link that handles its own
 * click (and prevents the default) is left alone.
 */
export function InAppLinks(): null {
  const { routes, runtime } = useShell();
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const latest = useRef({ routes, router, leave, runtime });
  latest.current = { routes, router, leave, runtime };
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const { routes: table, router: current, leave: ask, runtime: shell } = latest.current;
      const to = inAppTarget(
        event,
        { href: anchor.href, target: anchor.target, download: anchor.hasAttribute('download'), rel: anchor.rel },
        { origin: window.location.origin, href: window.location.href },
        table.parse,
        daemon => shell.daemons.get(daemon) !== undefined,
      );
      if (to === null) return;
      event.preventDefault();
      // An overlay opens over the page: the page and its forms stay, so there is nothing to ask about.
      const { pathname } = new URL(to, window.location.origin);
      if (overlayOf(table.parse(pathname)) !== undefined) current.navigate(to);
      else ask(() => current.navigate(to));
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return null;
}
