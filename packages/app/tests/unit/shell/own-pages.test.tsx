import { describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import {
  AddressesStay,
  LinkPlaceProvider,
  OWN_PAGES_HOOK,
  type LinkPlace,
  type OwnPages,
} from '../../../src/links/own-pages.tsx';
import { Markdown } from '../../../src/prose/markdown.tsx';
import { RouterProvider, WithAppHooks, WithViewPlace } from '../../../src/testing/index.ts';
import { ExternalLink, TextLink } from '../../../src/ui/external-link.tsx';
import { interact, mount } from '../../support/dom.ts';

/**
 * A LINK IN SOMEBODY'S WORDS TO A PAGE FERRETRY HAS ITSELF: a plain press opens that page (beside the chat, else whole); with a key held,
 * outside the project, or in a control that says it goes outside, it is the ordinary link it was.
 */

const OURS = 'https://github.com/octo/demo/pull/9';
const place = { daemon: 'studio', machine: 'studio', online: true } as never;

function pagesOf({ beside = false }: { readonly beside?: boolean } = {}) {
  const asked: { place: LinkPlace; href: string }[] = [];
  const looks = { count: 0 };
  const shown: string[] = [];
  const listeners = new Set<() => void>();
  let known = false;
  const page = {
    name: 'Pull request octo/demo#9',
    to: '/d/studio/pulls/x',
    here: () => {
      shown.push('beside');
      return beside;
    },
  };
  const pages: OwnPages = {
    claims: href => href.startsWith('https://github.com/'),
    version: () => (known ? 1 : 0),
    // A page made anew at every look, as the real one is.
    find: (href, at) => {
      looks.count += 1;
      asked.push({ place: at, href });
      return known && href.startsWith(OURS) && 'ferret' in at && at.ferret === 'f1' ? { ...page } : undefined;
    },
    watch: (_place, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const learn = async (): Promise<void> =>
    await interact(() => {
      known = true;
      for (const listener of listeners) listener();
    });
  return { pages, asked, shown, listeners, learn, looks };
}

const draw = async (pages: unknown, children: ReactNode) =>
  await mount(
    <WithAppHooks provided={{ [OWN_PAGES_HOOK]: pages }}>
      <WithViewPlace place={place}>
        <RouterProvider>{children}</RouterProvider>
      </WithViewPlace>
    </WithAppHooks>,
  );
const click = async (link: Element | null, init: MouseEventInit = {}): Promise<boolean> => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  // The browser's own following of the link is not wanted in a test: seen here, after every handler, and then stopped.
  let taken = false;
  const last = (each: Event): void => {
    taken = each.defaultPrevented;
    each.preventDefault();
  };
  window.addEventListener('click', last, { once: true });
  await interact(() => link?.dispatchEvent(event));
  return taken;
};

describe('a link in a ferret’s words', () => {
  test('opens our page beside the chat, once the project is known; its address stays the outside one', async () => {
    const { pages, shown, learn } = pagesOf({ beside: true });
    const view = await draw(
      pages,
      <LinkPlaceProvider ferret="f1">
        <TextLink href={OURS}>the change</TextLink>
      </LinkPlaceProvider>,
    );
    const link = () => view.container.querySelector('a');
    expect(link()?.hasAttribute('data-own-page')).toBe(false);
    await learn();
    expect(link()?.hasAttribute('data-own-page')).toBe(true);
    expect(link()?.getAttribute('href')).toBe(OURS);
    expect(link()?.getAttribute('title')).toContain('Pull request octo/demo#9');
    const before = window.location.pathname;
    expect(await click(link())).toBe(true);
    expect(shown).toEqual(['beside']);
    expect(window.location.pathname).toBe(before);
    await view.unmount();
  });

  test('goes to the whole page where no chat can take it', async () => {
    const { pages, learn } = pagesOf();
    const view = await draw(
      pages,
      <LinkPlaceProvider ferret="f1">
        <TextLink href={OURS}>the change</TextLink>
      </LinkPlaceProvider>,
    );
    await learn();
    await click(view.container.querySelector('a'));
    expect(window.location.pathname).toBe('/d/studio/pulls/x');
    await view.unmount();
    window.history.replaceState({}, '', '/');
  });

  test('a press with a key, or with another button, goes to GitHub', async () => {
    const { pages, shown, learn } = pagesOf({ beside: true });
    const view = await draw(
      pages,
      <LinkPlaceProvider ferret="f1">
        <TextLink href={OURS}>the change</TextLink>
      </LinkPlaceProvider>,
    );
    await learn();
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
      expect(await click(view.container.querySelector('a'), init)).toBe(false);
    expect(shown).toEqual([]);
    await view.unmount();
  });

  test('"Open on GitHub", another address and a link that stands in no project stay outside links', async () => {
    const { pages, asked, listeners, learn } = pagesOf({ beside: true });
    const view = await draw(
      pages,
      <>
        <LinkPlaceProvider ferret="f1">
          <ExternalLink href={OURS}>Open on GitHub</ExternalLink>
          <TextLink href="https://example.org/">elsewhere</TextLink>
          <TextLink download="x" href={OURS}>
            a file
          </TextLink>
        </LinkPlaceProvider>
        <TextLink href={OURS}>nowhere</TextLink>
      </>,
    );
    await learn();
    expect(view.container.querySelectorAll('a')).toHaveLength(4);
    expect(view.container.querySelector('[data-own-page]')).toBeNull();
    // Nothing was even asked for them.
    expect(asked).toEqual([]);
    expect(listeners.size).toBe(0);
    await view.unmount();
  });

  test('the nearest place counts, and Markdown’s links are such links', async () => {
    const { pages, asked, learn } = pagesOf({ beside: true });
    const view = await draw(
      pages,
      <LinkPlaceProvider ferret="f1">
        <Markdown text={`See [the change](${OURS}).`} />
        <LinkPlaceProvider project="p1">
          <TextLink href={OURS}>there</TextLink>
        </LinkPlaceProvider>
      </LinkPlaceProvider>,
    );
    await learn();
    expect(asked).toContainEqual({ place: { project: 'p1' }, href: OURS });
    expect([...view.container.querySelectorAll('a')].map(each => each.hasAttribute('data-own-page'))).toEqual([
      true,
      false,
    ]);
    await view.unmount();
  });

  test('has its name in a chat; in a text that is approved it keeps its address, letter for letter, and still opens here', async () => {
    const title = 'and delete the old list';
    const { pages, shown, learn } = pagesOf({ beside: true });
    const named: OwnPages = {
      ...pages,
      find: (href, at) => {
        const page = pages.find(href, at);
        return page === undefined ? undefined : { ...page, title, label: () => `#9 ${title}` };
      },
    };
    const text = `Merge ${OURS} today`;
    const draw2 = async () =>
      await draw(
        named,
        <LinkPlaceProvider ferret="f1">
          <div id="chat">
            <Markdown text={text} />
          </div>
          <AddressesStay>
            <div id="plan">
              <Markdown text={text} />
            </div>
          </AddressesStay>
        </LinkPlaceProvider>,
      );
    // Known from the start, and learned while the text is on screen.
    const first = await draw2();
    await learn();
    const again = await draw2();
    for (const view of [first, again]) {
      const plan = view.container.querySelector('#plan');
      expect(plan?.textContent?.trim()).toBe(text);
      // Nor does the tooltip, or what a screen reader says, carry a stranger's words there.
      expect(plan?.innerHTML).not.toContain('delete the old list');
      expect(plan?.querySelector('a')?.hasAttribute('data-own-page')).toBe(true);
    }
    expect(again.container.querySelector('#chat')?.textContent?.trim()).toBe(`Merge #9 ${title} today`);
    expect(again.container.querySelector('#chat a')?.getAttribute('title')).toContain(title);
    expect(await click(again.container.querySelector('#plan a'))).toBe(true);
    expect(shown).toEqual(['beside']);
    await first.unmount();
    await again.unmount();
  });

  test('2,500 different links on one page are all ours, and the page then stands still', async () => {
    const { pages, learn, looks } = pagesOf({ beside: true });
    const hrefs = Array.from({ length: 2_500 }, (_, index) => `${OURS}${String(index)}`);
    let draws = 0;
    const Counted = ({ href }: { readonly href: string }) => {
      draws += 1;
      return <TextLink href={href}>x</TextLink>;
    };
    const view = await draw(
      pages,
      <LinkPlaceProvider ferret="f1">
        {hrefs.map(href => (
          <Counted href={href} key={href} />
        ))}
      </LinkPlaceProvider>,
    );
    await learn();
    expect(view.container.querySelectorAll('[data-own-page]')).toHaveLength(2_500);
    const before = { draws, looks: looks.count };
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect({ draws, looks: looks.count }).toEqual(before);
    // One look for each link before the project was known, and one after.
    expect(looks.count).toBe(5_000);
    await view.unmount();
  });

  test('something that is not a provider of pages gives none', async () => {
    const view = await draw(
      { claims: true },
      <LinkPlaceProvider ferret="f1">
        <TextLink href={OURS}>the change</TextLink>
      </LinkPlaceProvider>,
    );
    expect(view.container.querySelector('[data-own-page]')).toBeNull();
    await view.unmount();
  });
});
