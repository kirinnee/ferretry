/**
 * LINKS BETWEEN THE PAGES OF ONE DOCUMENT (`[Rain](rain.md#how)`). Only the document that holds the pages can say what a relative link
 * stands for (`ReferenceSurface.pageLink`), and it says it for its own pages alone. Everything else stays what it is without the door: words,
 * or an ordinary link to the outside web. A chat never lends the door, so there the same text has no such link at all.
 */
import { describe, expect, it } from 'bun:test';
import { type PageLink, type ReferenceSurface, ReferenceSurfaceProvider } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { inShell } from './surface-fixture.tsx';

const TEXT = [
  '[page](rain.md#how) [up](../rain.md) [root](/rain.md) [out](https://example.com/rain.md) [script](javascript:alert(1))',
  '[missing](snow.md) [another design](C13/rain.md) [task](/d/x/task/C13)',
].join('\n\n');

const settle = async () =>
  await interact(async () => {
    for (let spin = 0; spin < 12; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });

const draw = async (surface: ReferenceSurface, fileKey?: string) => {
  const view = await mount(
    inShell(
      <ReferenceSurfaceProvider surface={surface}>
        <HypermediaProse text={TEXT} {...(fileKey === undefined ? {} : { fileKey })} />
      </ReferenceSurfaceProvider>,
    ) as ReactElement,
  );
  await settle();
  return view;
};

describe('a link to a page of the same document', () => {
  const opened: string[] = [];
  const asked: string[] = [];
  const pageLink = (href: string): PageLink | null => {
    asked.push(href);
    return href === 'rain.md#how'
      ? { title: 'Rain', href: '/task/C12?page=rain', open: () => opened.push(href) }
      : null;
  };

  it('opens the page, and a press with a modifier is the browser’s own', async () => {
    const view = await draw({ pageLink }, 'page:C12:when');
    const link = view.container.querySelector<HTMLAnchorElement>('a.fy-page-link');
    expect(link?.textContent).toBe('page');
    expect(link?.getAttribute('href')).toBe('/task/C12?page=rain');
    expect(link?.title).toBe('Rain');
    const press = (init: MouseEventInit): boolean => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
      link?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press({ ctrlKey: true })).toBe(false);
    expect(opened).toEqual([]);
    expect(press({})).toBe(true);
    expect(opened).toEqual(['rain.md#how']);
    await view.unmount();
  });

  it('is only that: a path out of the document, an address, a script and an unknown page stay as they are without it', async () => {
    const view = await draw({ pageLink }, 'page:C12:when');
    const links = [...view.container.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')]);
    expect(links).toEqual([
      ['page', '/task/C12?page=rain'],
      ['out', 'https://example.com/rain.md'],
    ]);
    for (const words of ['up', 'root', 'script', 'missing', 'another design', 'task'])
      expect(view.container.textContent).toContain(words);
    // The document is never even asked about an address, a script or a place of the app: the door before it drops them.
    expect(asked.every(href => !/^(?:https?:|javascript:|\/)/u.test(href))).toBe(true);
    await view.unmount();
  });

  it('is words in a chat, which lends no door', async () => {
    const view = await draw({});
    expect(view.container.querySelector('a.fy-page-link')).toBeNull();
    expect([...view.container.querySelectorAll('a')].map(link => link.textContent)).toEqual(['out']);
    await view.unmount();
  });
});
