import { afterEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { blockEndedBy, useLinkLabel } from '../../../src/links/link-label.ts';
import { interact, mount } from '../../support/dom.ts';

/** A LINK'S NAME comes with its first drawing, or later where nothing can move; else the address stays. */

const HREF = 'https://example.org/pull/9';
const NAME = () => <b>#9 Water the roses</b>;
let learn: () => void = () => undefined;
let grow: (href: string, name?: () => React.ReactNode) => void = () => undefined;
/** Words handed over as an element, as the chat's renderer does it. */
const Words = ({ text }: { readonly text: string }) => <>{text}</>;

function Link({ known, first, words }: { readonly known: boolean; readonly first: boolean; readonly words?: string }) {
  const [at, setAt] = useState<{ readonly href: string; readonly name: (() => React.ReactNode) | undefined }>({
    href: HREF,
    name: known ? NAME : undefined,
  });
  learn = () => setAt(was => ({ ...was, name: NAME }));
  grow = (href, name) => setAt({ href, name });
  const { label, ref } = useLinkLabel(at.name, at.href, first);
  return (
    <a href={at.href} ref={ref}>
      {label ?? <Words text={words ?? at.href} />}
    </a>
  );
}
const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight') as PropertyDescriptor;
/** The paragraph is one line with the address in it, and `named` lines high with the name. */
const tall = (named: number): void => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.querySelector('b') === null ? 20 : 20 * named;
    },
  });
};
afterEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
});

describe('the name of a link that was an address', () => {
  test('is there from the first drawing when it is known by then, whatever follows it', async () => {
    const view = await mount(
      <p>
        <Link first known /> and more
      </p>,
    );
    expect(view.container.querySelector('a')?.textContent).toBe('#9 Water the roses');
    await view.unmount();
  });

  test('comes later at the end of a paragraph that keeps its height, and does not when the paragraph would grow', async () => {
    for (const [lines, words] of [
      [1, '#9 Water the roses'],
      [2, HREF],
    ] as const) {
      tall(lines);
      const view = await mount(
        <p>
          Ready: <Link first={false} known={false} />
        </p>,
      );
      await interact(() => learn());
      expect(view.container.querySelector('a')?.textContent).toBe(words);
      await view.unmount();
    }
  });

  test('never comes later in the middle of a line, also when the page was ours only then', async () => {
    tall(1);
    const view = await mount(
      <p>
        See <Link first={false} known /> first.
      </p>,
    );
    expect(view.container.querySelector('a')?.textContent).toBe(HREF);
    await view.unmount();
  });
});

describe('the words of a link', () => {
  test('that somebody gave it stay, whatever is known', async () => {
    const view = await mount(
      <p>
        <Link first known words="the roses" />
      </p>,
    );
    expect(view.container.querySelector('a')?.textContent).toBe('the roses');
    await view.unmount();
  });

  test('follow an address that grows while its message is written: never the name of the one before', async () => {
    const view = await mount(
      <p>
        <Link first known /> and more
      </p>,
    );
    const words = () => view.container.querySelector('a')?.textContent;
    expect(words()).toBe('#9 Water the roses');
    await interact(() => grow(`${HREF}4`));
    expect(words()).toBe(`${HREF}4`);
    await interact(() => grow(`${HREF}42`, () => <b>#942 Mend the hose</b>));
    expect(words()).toBe('#942 Mend the hose');
    await view.unmount();
  });
});

describe('the block a link ends', () => {
  test('is found through the inline elements around it, and is none when words follow', async () => {
    const view = await mount(
      <section>
        <p id="ends">
          a{' '}
          <em style={{ display: 'inline' }}>
            <a href="/x">b</a>
          </em>{' '}
        </p>
        <p id="goes-on">
          <em style={{ display: 'inline' }}>
            <a href="/x">b</a>
          </em>
          c
        </p>
      </section>,
    );
    const link = (id: string) => view.container.querySelector(`#${id} a`) as Element;
    expect(blockEndedBy(link('ends'))?.id).toBe('ends');
    expect(blockEndedBy(link('goes-on'))).toBeUndefined();
    await view.unmount();
  });
});
