import { Menu } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import { PageThemeSwitch } from '../ui/theme-toggle.tsx';
import { type PairedDaemon, daemonTitle } from '../daemons/daemon-list.ts';
import { type Route } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { NavCount } from './device-panels.tsx';
import { drawerState } from './drawer-state.ts';
import { ShellIndicators } from './indicators.tsx';
import { useRuntimeVersion, useShell } from './context.tsx';

/**
 * THE PHONE'S TITLE BAR (E2 gap 31): v4 puts the page's name at the top of every phone page, the menu button (the drawer) on its left
 * and the theme's on its right, so the person can tell which screen they are on (the bottom bar names a place, but Settings and
 * the pages with no bottom entry show none). The wide frame has no such bar: its nav already says where you are.
 *
 * A ferret's own page draws its own header (the ferret's name and its tabs), so it gets no second one here.
 */

type Named = ReturnType<typeof phoneTitleOf>;

/**
 * J15: a computer's first page says only the computer's name in the bar (it used to say "Home" with the name again in a heading under it).
 * The name is the paired record's own; where it is not known the bar keeps "Home".
 */
function withComputerName(named: Named, paired: PairedDaemon | undefined): Named {
  if (named === undefined || paired === undefined) return named;
  const name = daemonTitle(paired);
  return name.trim() === '' ? named : { ...named, title: name };
}

/** The words on the bar for this route, with the plugin screen a count belongs to (none for the shell's own pages). */
export function phoneTitleOf(
  route: Route,
): { readonly title: string; readonly count?: { readonly plugin: string; readonly screen: string } } | undefined {
  switch (route.kind) {
    case 'home':
      return { title: 'Daemons' };
    case 'device-settings':
    case 'daemon-settings':
      return { title: 'Settings' };
    case 'daemon-home':
      return { title: 'Home' };
    case 'screen':
      if (route.params.ferret !== undefined) return undefined;
      return { title: route.screen.label, count: { plugin: route.screen.plugin, screen: route.screen.id } };
    case 'not-found':
      return undefined;
  }
}

/** The attribute that makes a page heading screen-reader-only (shell.css): the bar already names the page on screen. */
const DUPLICATE_MARK = 'data-phone-title-duplicate';

const sameWords = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Does the page under the bar already draw its own heading with the bar's words? Projects, Insights, Settings and the
 * daemon list do, and a second visible "Projects" 40 px under the bar wastes the first lines of a phone (J12). Read from
 * the page's own region after each render, since the page is a plugin's and the shell cannot know what it draws. Such a
 * heading is marked (the one place for every page) so shell.css keeps it for screen readers only; the bar's words stay on
 * screen. A heading that is already screen-reader-only (the Inbox's) is left alone, and so is any heading with other words
 * (an opened item). Returns whether the page has an h1 at all (then the bar's name is a plain line, one h1 per page).
 */
function usePageDrawsOwnH1(title: string | undefined): boolean {
  const [own, setOwn] = useState(false);
  useLayoutEffect(() => {
    // No title to compare (a wide screen, a ferret's own page: no bar is drawn): nothing to mark and nothing to watch, so a chat that streams pays nothing.
    if (title === undefined) {
      setOwn(false);
      return undefined;
    }
    const main = document.querySelector('[data-slot="main"]');
    if (main === null) return undefined;
    const read = (): void => {
      setOwn(main.querySelector('h1') !== null);
      for (const heading of main.querySelectorAll('h1, h2')) {
        const same =
          title !== undefined && !heading.classList.contains('sr-only') && sameWords(heading.textContent ?? '', title);
        if (same) heading.setAttribute(DUPLICATE_MARK, '');
        else heading.removeAttribute(DUPLICATE_MARK);
      }
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(main, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      for (const heading of main.querySelectorAll(`[${DUPLICATE_MARK}]`)) heading.removeAttribute(DUPLICATE_MARK);
    };
  }, [title]);
  return own;
}

/** The bar's name: a heading, or a plain line where the page has its own heading. */
function Title({
  as: Tag,
  className,
  children,
}: {
  readonly as: 'h1' | 'p';
  readonly className: string;
  readonly children: React.ReactNode;
}) {
  return <Tag className={className}>{children}</Tag>;
}

export function PhoneTitleBar() {
  const { viewport, runtime } = useShell();
  const { route } = useRouter();
  useRuntimeVersion(runtime);
  const named = withComputerName(
    phoneTitleOf(route),
    route.kind === 'daemon-home' ? runtime.daemons.get(route.daemon) : undefined,
  );
  const phone = viewport === 'phone';
  const pageHasH1 = usePageDrawsOwnH1(phone ? named?.title : undefined);
  if (!phone) return null;
  if (named === undefined) return null;
  return (
    <div className="fy-phone-title" data-slot="phone-title">
      <button
        type="button"
        className="fy-phone-title__side fy-phone-title__button"
        aria-label="Menu"
        aria-haspopup="dialog"
        onClick={() => drawerState.setOpen(true)}
      >
        <Menu aria-hidden="true" size={20} />
      </button>
      {/* A page inside Settings puts its way back here ("‹ Logins", pages.tsx): the bar's own name then stands aside. */}
      <span className="fy-phone-title__back" data-slot="phone-title-back" />
      {/* The bar's name is the page's h1 only where the page draws none of its own. */}
      <Title as={pageHasH1 ? 'p' : 'h1'} className="fy-phone-title__text">
        {named.title}
        {named.count === undefined ? null : (
          <NavCount plugin={named.count.plugin} screen={named.count.screen} label={named.title} />
        )}
      </Title>
      <span className="fy-phone-title__side fy-phone-title__end">
        <ShellIndicators />
        <PageThemeSwitch onPhone />
      </span>
    </div>
  );
}
