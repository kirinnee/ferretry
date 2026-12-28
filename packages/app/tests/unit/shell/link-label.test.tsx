import { afterEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { blockEndedBy, useLinkLabel } from '../../../src/links/link-label.ts';
import { interact, mount } from '../../support/dom.ts';

/** A LINK'S NAME comes with its first drawing, or later where nothing can move; else the address stays. */

const NAME = () => <b>#9 Water the roses</b>;
let learn: () => void = () => undefined;

function Link({ known, first }: { readonly known: boolean; readonly first: boolean }) {
  const [name, setName] = useState<(() => React.ReactNode) | undefined>(() => (known ? NAME : undefined));
  learn = () => setName(() => NAME);
  const { label, ref } = useLinkLabel(name, first);
  return (
    <a href="https://example.org/" ref={ref}>
      {label ?? 'the address'}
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
      [2, 'the address'],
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
    expect(view.container.querySelector('a')?.textContent).toBe('the address');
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
