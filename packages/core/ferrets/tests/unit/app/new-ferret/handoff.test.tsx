import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, must, RouterProvider } from '@ferretry/app/testing';
import { createNewFerretHandoff, newFerretHandoff } from '../../../../contract/index.ts';
import { createNewFerretScreen } from '../../../../app/views/new-ferret.tsx';
import { scripted } from '../support/client.ts';

const SCREENS = [{ plugin: 'ferrets', id: 'new-ferret', path: 'new', label: 'New ferret' }];
const WORDS = 'Please ask me for the tool jq';

/** New ferret as the app draws it, at an address. */
const screenAt = async (address: string) => {
  ensureDom();
  window.history.pushState(null, '', address);
  const Screen = createNewFerretScreen(scripted({ 'GET /v1/ferrets': [] })) as (props: object) => React.ReactNode;
  const page = await mount(
    <RouterProvider screens={SCREENS}>
      <Screen />
    </RouterProvider>,
  );
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
  const prompt = (): string =>
    must(page.container.querySelector('textarea') as HTMLTextAreaElement | null, 'the prompt box').value;
  return { page, prompt };
};

afterEach(() => {
  newFerretHandoff.clear();
  // Words a person touched are kept for a reload: the next row starts on a browser that kept nothing.
  localStorage.clear();
});

describe('words handed to New ferret', () => {
  it('are held for one machine until the page takes them', () => {
    const handoff = createNewFerretHandoff();
    expect(handoff.peek('a')).toBeUndefined();
    handoff.give('a', WORDS);
    expect(handoff.peek('b')).toBeUndefined();
    expect(handoff.peek('a')).toBe(WORDS);
    expect(handoff.peek('a')).toBe(WORDS);
    handoff.clear();
    expect(handoff.peek('a')).toBeUndefined();
  });

  it('start in the editable prompt box, once', async () => {
    newFerretHandoff.give('here', WORDS);
    const first = await screenAt('/d/here/new');
    expect(first.prompt()).toBe(WORDS);
    await first.page.unmount();
    const again = await screenAt('/d/here/new');
    expect(again.prompt()).toBe('');
    await again.page.unmount();
  });

  it('bring the task they are about: the page says it, and it can be taken off', async () => {
    newFerretHandoff.give('here', WORDS, { id: 'F3', title: 'Bird Search' });
    const { page } = await screenAt('/d/here/new?folder=%2Fw');
    const line = (): Element | null => page.container.querySelector('[data-new-ferret-task="F3"]');
    expect(line()?.textContent).toContain('For task &F3: Bird Search');
    await interact(() => must(line()?.querySelector('button') ?? null, 'the way off').click());
    expect(line()).toBeNull();
    await page.unmount();
    newFerretHandoff.give('there', WORDS);
    expect(newFerretHandoff.peekTask('there')).toBeUndefined();
  });

  it('are never read from the address: ?prompt= is ignored', async () => {
    const screen = await screenAt('/d/here/new?prompt=planted-words&folder=%2Fw');
    expect(screen.prompt()).toBe('');
    expect(screen.page.container.innerHTML).not.toContain('planted-words');
    await screen.page.unmount();
  });
});
