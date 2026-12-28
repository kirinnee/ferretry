import { afterEach, describe, expect, it, jest } from 'bun:test';
import { ensureDom, interact, mount, must } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { useState } from 'react';
import { findPlace, commentName, placeKey } from '../../../app/features/pr-page/place.ts';
import { HERE, MISSING_MS, useGoTo } from '../../../app/lib/go-to.ts';
import type { ThingPlace } from '../../../app/lib/thing.ts';

// The rows touch the window and the clock before the first page is mounted: alone, no other file has made a window yet.
ensureDom();

const comment: ThingPlace = { comment: 'issuecomment-2' };

/** A page that fills late: its second comment comes when the button is pressed. */
function Page({ at, asked = 1 }: { readonly at: ThingPlace | undefined; readonly asked?: number }) {
  const [full, setFull] = useState(false);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const going = useGoTo(root, within => (at === undefined ? [] : findPlace(within, at)), placeKey(at, asked));
  return (
    <div data-going={going} ref={setRoot}>
      <button onClick={() => setFull(true)} type="button">
        fill
      </button>
      <p data-gh-at="issuecomment-1">one</p>
      {full && (
        <details>
          <p data-gh-at="issuecomment-2">two</p>
        </details>
      )}
    </div>
  );
}
const goingOf = (root: HTMLElement) => root.querySelector('[data-going]')?.getAttribute('data-going');

afterEach(() => {
  jest.useRealTimers();
});

describe('going to the place a link names', () => {
  it('waits for a comment that is not there yet, opens the fold it is in, marks it, and goes once', async () => {
    const scrolled: Element[] = [];
    const putBack = rememberOwn(Element.prototype, 'scrollIntoView');
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const mounted = await mount(<Page at={comment} />);
    expect(goingOf(mounted.container)).toBe('going');
    await interact(() => must(mounted.container.querySelector('button'), 'fill').click());
    await interact(async () => await Promise.resolve());
    const place = must(mounted.container.querySelector('[data-gh-at="issuecomment-2"]'), 'the comment');
    expect(goingOf(mounted.container)).toBe('there');
    expect(place.hasAttribute(HERE)).toBe(true);
    expect(place.closest('details')?.open).toBe(true);
    // Only what stands in this page: the window is shared, and something an earlier file left behind may scroll too.
    const here = scrolled.filter(each => mounted.container.contains(each));
    expect(here.map(each => each.getAttribute('data-gh-at') ?? each.tagName)).toEqual(['issuecomment-2']);
    expect(here[0] === place).toBe(true);
    await mounted.unmount();
    putBack();
  });

  it('says so when the place does not come, and leaves a person who scrolls where they are', async () => {
    jest.useFakeTimers();
    const mounted = await mount(<Page at={comment} />);
    await interact(() => {
      jest.advanceTimersByTime(MISSING_MS);
    });
    expect(goingOf(mounted.container)).toBe('missing');
    await mounted.unmount();
    const other = await mount(<Page at={comment} />);
    const root = must(other.container.querySelector<HTMLElement>('[data-going]'), 'root');
    await interact(() => root.dispatchEvent(new Event('wheel')));
    await interact(() => must(root.querySelector('button'), 'fill').click());
    expect(goingOf(other.container)).toBe('nowhere');
    expect(root.querySelector(`[${HERE}]`)).toBeNull();
    await other.unmount();
  });

  it('a page with no place asked for goes nowhere', async () => {
    const mounted = await mount(<Page at={undefined} />);
    expect(goingOf(mounted.container)).toBe('nowhere');
    await mounted.unmount();
  });
});

describe('finding a place', () => {
  const diff = document.createElement('div');
  diff.innerHTML = `<section data-diff-file="a.ts"></section>${[1, 2, 3, 4]
    .map(n => `<i data-diff-path="a.ts" data-diff-side="${n === 4 ? 'left' : 'right'}" data-diff-number="${n}"></i>`)
    .join('')}<i data-diff-path="b.ts" data-diff-side="right" data-diff-number="2"></i>`;
  const numbers = (at: ThingPlace) => findPlace(diff, at).map(each => each.dataset.diffNumber);

  it('takes the lines asked for, of that file and that side', () => {
    expect(numbers({ path: 'a.ts', line: 2, endLine: 3 })).toEqual(['2', '3']);
    expect(numbers({ path: 'a.ts', line: 3 })).toEqual(['3']);
    expect(numbers({ path: 'a.ts', line: 4 })).toEqual([]);
    expect(numbers({ path: 'a.ts', line: 4, side: 'left' })).toEqual(['4']);
    expect(findPlace(diff, { path: 'a.ts' }).map(each => each.dataset.diffFile)).toEqual(['a.ts']);
  });

  it('knows a comment by the name in its own address', () => {
    expect(commentName('https://github.com/octo/demo/pull/7#discussion_r5')).toBe('discussion_r5');
    expect(commentName('https://github.com/octo/demo/pull/7')).toBeUndefined();
    expect(commentName('no address')).toBeUndefined();
  });

  it('asked for again is another going', () => {
    expect(placeKey(comment, 1)).not.toBe(placeKey(comment, 2));
    expect(placeKey(undefined, 1)).toBe('');
  });
});
