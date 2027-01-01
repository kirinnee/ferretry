/**
 * WHAT WATCHES A PAGE FOR GROWTH STANDS AROUND EVERY PAGE, the chat that streams an answer too: it looks anew for the elements the page is laid
 * out in only when one of them may have come or gone.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { watchGrowth } from '../../../src/scroll/page-growth.ts';
import { interact } from '../../support/dom.ts';

const real = { style: globalThis.getComputedStyle, sizes: globalThis.ResizeObserver };
let stop = (): void => undefined;
afterEach(() => {
  stop();
  globalThis.getComputedStyle = real.style;
  globalThis.ResizeObserver = real.sizes;
  document.body.replaceChildren();
});

const page = (html: string) => {
  const region = document.createElement('div');
  region.innerHTML = html;
  document.body.append(region);
  const watched = new Set<Element>();
  globalThis.ResizeObserver = class {
    observe(element: Element): void {
      watched.add(element);
    }
    unobserve(element: Element): void {
      watched.delete(element);
    }
    disconnect(): void {}
  } as never;
  let changes = 0;
  stop = watchGrowth(region, () => {
    changes += 1;
  });
  const names = (): readonly string[] => [...watched].map(element => element.id).toSorted();
  return { region, names, changes: () => changes };
};
const byId = (id: string): HTMLElement => document.querySelector<HTMLElement>(`#${id}`) as HTMLElement;

describe('what watches a page for growth', () => {
  test('asks for no style when an answer streams deep in the page, and hears each change', async () => {
    const { changes } = page('<article id="chat"><p id="answer">a</p></article>');
    let asked = 0;
    globalThis.getComputedStyle = ((element: Element) => {
      asked += 1;
      return real.style(element);
    }) as typeof getComputedStyle;
    for (let piece = 0; piece < 100; piece += 1)
      await interact(() => {
        byId('answer').append(' and more');
        byId('chat').append(document.createElement('p'));
        (byId('answer').firstChild as Text).data = String(piece);
      });
    expect(asked).toBe(0);
    expect(changes()).toBe(100);
  });

  test('watches what comes beside it, also inside a wrapper that has no box, and lets go of what went', async () => {
    const { region, names } = page('<div id="wrap" style="display: contents"><article id="one">one</article></div>');
    expect(names()).toEqual(['one']);
    await interact(() => byId('wrap').insertAdjacentHTML('beforeend', '<article id="two">two</article>'));
    expect(names()).toEqual(['one', 'two']);
    await interact(() => region.insertAdjacentHTML('beforeend', '<article id="three">three</article>'));
    expect(names()).toEqual(['one', 'three', 'two']);
    await interact(() => byId('one').remove());
    expect(names()).toEqual(['three', 'two']);
  });
});
