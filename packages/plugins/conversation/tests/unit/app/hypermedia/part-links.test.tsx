/**
 * THE LINKS DURIAN DRAWS ITSELF go the app's own way of opening links, never over the app; and in a text of strangers each says its address.
 */
import { describe, expect, it } from 'bun:test';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount, must, settleUntil, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { fixture, inShell } from './surface-fixture.tsx';

const FENCE = '`'.repeat(3);
const FILE = 'https://example.com/seeds.csv';
const DOWNLOADS = [`${FENCE}downloads`, `${FILE} "The seeds" 2 KB`, FENCE].join('\n');
const WORDS = [`${FENCE}glossary`, 'term "Mulch": straw, as [the book](https://example.com/book) says', FENCE].join(
  '\n',
);

const show = async (text: string, more: object = {}, around = (node: ReactNode): ReactNode => node) => {
  const mounted = await mount(
    inShell(
      around(
        <ReferenceSurfaceProvider surface={fixture().surface}>
          <HypermediaProse text={text} {...more} />
        </ReferenceSurfaceProvider>,
      ),
    ) as never,
  );
  await settleUntil(() => mounted.container.querySelector('.dh-doc a[href^="http"]') !== null, 'the link', interact);
  return mounted;
};

describe('a link that a part draws itself', () => {
  for (const [name, text, link, href] of [
    ['the Download of a file at an address', DOWNLOADS, 'a[download]', FILE],
    ['a link in the meaning of a word', WORDS, '.glossary a', 'https://example.com/book'],
  ] as const)
    it(`${name} goes the app’s own way`, async () => {
      const opened: (string | undefined)[] = [];
      const provision = {
        activate: (click: Event, target: { readonly href: string | undefined }) => {
          opened.push(target.href);
          click.preventDefault();
          return true;
        },
        open: () => {},
        sheet: null,
        destination: () => 'in-app',
      };
      const runtime = {
        subscribe: () => () => {},
        version: () => 0,
        appHook: () => undefined,
        linkProvision: () => provision,
      };
      const shell = { runtime };
      const { container, unmount } = await show(text, {}, node => (
        <ShellContext value={shell as never}>
          <WithViewPlace place={{ daemon: 'd1', machine: 'garden' } as never}>{node}</WithViewPlace>
        </ShellContext>
      ));
      const press = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      await interact(() => must(container.querySelector(link), name).dispatchEvent(press));
      expect(opened).toEqual([href]);
      expect(press.defaultPrevented).toBe(true);
      await unmount();
    });

  it('where nothing takes the press it opens beside the app; a file the page made itself is saved', async () => {
    const { container, unmount } = await show(DOWNLOADS);
    const link = must(container.querySelector<HTMLAnchorElement>('a[download]'), 'the Download');
    // The test page follows no link: only what the browser would be told is read.
    container.addEventListener('click', event => event.preventDefault());
    await interact(() => link.click());
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
    const made = document.createElement('a');
    made.href = 'blob:https://example.com/1';
    made.download = 'copy.pdf';
    must(container.querySelector('.dh-doc'), 'the text').append(made);
    await interact(() => made.click());
    expect(made.target).toBe('');
    await unmount();
  });
});

describe('a text of strangers', () => {
  /** The rule of the sheet that writes an address after a link, without the words it writes (`dh-theme.css`). */
  const rule = async (): Promise<string> => {
    const css = await Bun.file(new URL('../../../../app/hypermedia/dh-theme.css', import.meta.url)).text();
    const found = /^(\.fy-hm\[data-fy-strangers\][^{]*)::after \{\s*content: ' \(' attr\(href\) '\)';/mu.exec(css)?.[1];
    return must(found, 'the rule that says the address').replaceAll("'http' i", "'http'");
  };
  const strangers = { standIn: null };

  it('has the address beside every link a part draws, and not a second time beside one in prose', async () => {
    const said = await rule();
    const { container, unmount } = await show(`[A bank](https://example.com/p)\n\n${DOWNLOADS}\n\n${WORDS}`, {
      strangers,
    });
    await settleUntil(() => container.querySelector('a[download]') !== null, 'the parts', interact);
    await settleUntil(() => container.querySelector('.glossary a') !== null, 'the parts', interact);
    expect([...container.querySelectorAll(said)].map(link => link.getAttribute('href'))).toEqual([
      FILE,
      'https://example.com/book',
    ]);
    await unmount();
  });

  it('is the only one: a ferret’s own text says its links by their words', async () => {
    const { container, unmount } = await show(DOWNLOADS);
    expect(container.querySelectorAll(await rule())).toHaveLength(0);
    await unmount();
  });
});
