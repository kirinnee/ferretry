import { afterEach, describe, expect, it } from 'bun:test';
import { DataViewSwitch, useDataView } from '../../../src/ui/data-view.tsx';
import { localKey } from '../../../src/storage/names.ts';
import { interact, mount, must } from '../../support/dom.ts';

const KEY = localKey('app', 'data-view');
const Reader = () => <p data-reader="">{useDataView()}</p>;
const readers = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-reader]')].map(node => node.textContent ?? '');

afterEach(() => globalThis.localStorage.removeItem(KEY));

describe('DataViewSwitch', () => {
  it('reads a damaged stored value as practical', async () => {
    globalThis.localStorage.setItem(KEY, 'sparkly');
    const view = await mount(<Reader />);
    expect(readers(view.container)).toEqual(['practical']);
    await view.unmount();
  });

  it('changes every mounted reader at once and remembers the choice', async () => {
    const view = await mount(
      <>
        <DataViewSwitch />
        <Reader />
        <Reader />
      </>,
    );
    expect(readers(view.container)).toEqual(['practical', 'practical']);
    const cool = must(view.container.querySelector('[data-segment="cool"]'), 'the Cool segment');
    await interact(() => (cool as HTMLElement).click());
    expect(readers(view.container)).toEqual(['cool', 'cool']);
    expect(globalThis.localStorage.getItem(KEY)).toBe('cool');
    expect(cool.getAttribute('aria-checked')).toBe('true');
    // The choice is process-wide: leave the device as it was found.
    await interact(() => (view.container.querySelector('[data-segment="practical"]') as HTMLElement).click());
    await view.unmount();
  });
});
