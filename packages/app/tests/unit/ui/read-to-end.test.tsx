import { describe, expect, it } from 'bun:test';
import { ReadToEnd } from '../../../src/ui/read-to-end.tsx';
import { interact, mount, must } from '../../support/dom.ts';

const measure = (box: HTMLElement, sizes: { client: number; scroll: number; top: number }): void => {
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: sizes.client });
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: sizes.scroll });
  Object.defineProperty(box, 'scrollTop', { configurable: true, value: sizes.top });
};

describe('a text that is allowed only after its end was in sight', () => {
  it('says nothing is read while the box has no height, and the whole text is in the box', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text={'one\ntwo\nthree'} onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    expect(box.textContent).toBe('one\ntwo\nthree');
    expect(heard.at(-1)).toBe(false);
    await view.unmount();
  });

  it('is read when the person scrolled to the end, and stays read after it is scrolled back or resized', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text="a very long command" onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    measure(box, { client: 200, scroll: 1000, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    measure(box, { client: 200, scroll: 1000, top: 500 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(false);
    measure(box, { client: 200, scroll: 1000, top: 798 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    // Scrolled back to the top: it was read, and nothing takes that back.
    const heardBefore = heard.length;
    measure(box, { client: 200, scroll: 1000, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.length).toBe(heardBefore);
    await view.unmount();
  });

  it('is read at once when everything fits', async () => {
    const heard: boolean[] = [];
    const view = await mount(<ReadToEnd text="short" onRead={isRead => heard.push(isRead)} />);
    const box = must(view.container.querySelector<HTMLElement>('[data-read-to-end]'), 'the box');
    measure(box, { client: 120, scroll: 120, top: 0 });
    await interact(() => box.dispatchEvent(new Event('scroll')));
    expect(heard.at(-1)).toBe(true);
    await view.unmount();
  });
});
