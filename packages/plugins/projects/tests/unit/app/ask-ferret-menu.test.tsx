import { describe, expect, it } from 'bun:test';
import { interact, mount, must, ShellContext } from '@ferretry/app/testing';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import { askMenuItems, AskFerretMenu, NO_BOX_WORDS } from '../../../app/features/file-reader/ask-ferret-menu.tsx';
import { ferret, clickEvent } from './support/client.ts';

const about = () => ({ path: 'src/a.ts', text: 'one\ntwo', selection: { line: 2, endLine: 3 } });
const WORDS = 'src/a.ts:2-3\n\n> one\n> two\n\n';

const kept: [string, string][] = [];
const keeper = { keep: (id: string, words: string) => void kept.push([id, words]) };

const menu = (navigated: string[], ferrets: Parameters<typeof AskFerretMenu>[0]['ferrets'], hook: unknown = keeper) => (
  <ShellContext.Provider
    value={
      {
        runtime: {
          appHook: () => (hook === null ? undefined : hook),
          subscribe: () => () => undefined,
          version: () => 0,
        },
      } as never
    }
  >
    <AskFerretMenu
      daemon="workstation"
      folder="/work/ferretry"
      ferrets={ferrets}
      about={about}
      onNavigate={to => void navigated.push(to)}
    />
  </ShellContext.Provider>
);

const open = async (view: Awaited<ReturnType<typeof mount>>) =>
  await interact(() =>
    must(view.container.querySelector('button[aria-haspopup="menu"]'), 'the button').dispatchEvent(clickEvent()),
  );
const rows = (view: Awaited<ReturnType<typeof mount>>) =>
  [...view.container.querySelectorAll('[role="menuitem"]')].map(item => item.textContent ?? '');

describe('Ask a ferret about this (the app’s own menu)', () => {
  it('always opens a list, also with one ferret: its name and what it is doing, then "A new ferret" at the end', async () => {
    const view = await mount(menu([], [ferret('f-1', '/work/ferretry', { name: 'hayden', state: 'working' })]));
    await open(view);
    expect(rows(view)).toEqual(['haydenWorking', 'A new ferret']);
    expect(view.container.querySelector('[role="menu"]')).not.toBeNull();
    await view.unmount();
  });

  it('with no ferret the list holds only "A new ferret"', async () => {
    const view = await mount(menu([], []));
    await open(view);
    expect(rows(view)).toEqual(['A new ferret']);
    await view.unmount();
  });

  it('puts running ferrets first and stopped ones at the end, behind a "Stopped" heading', () => {
    const items = askMenuItems(
      [
        ferret('s', '/w', { name: 'old', state: 'stopped' }),
        ferret('a', '/w', { name: 'busy', state: 'working' }),
        ferret('b', '/w', { name: 'idle', state: 'idle' }),
      ],
      () => undefined,
      () => undefined,
      true,
    );
    expect(items.map(item => item.label)).toEqual(['busy', 'idle', 'old', 'A new ferret']);
    expect(items[2]?.heading).toBe('Stopped');
    expect(items.every(item => item.disabled !== true)).toBe(true);
  });

  it('without Conversation no ferret row can be chosen and says why; "A new ferret" still can', async () => {
    const view = await mount(menu([], [ferret('f-1', '/work/ferretry', { name: 'hayden' })], null));
    await open(view);
    expect(rows(view)[0]).toBe(`hayden${NO_BOX_WORDS}`);
    expect(view.container.querySelector('[data-menu-key="f-1"]')?.hasAttribute('disabled')).toBe(true);
    await view.unmount();
  });

  it('A new ferret hands the words to New ferret and opens it for this folder; nothing is sent', async () => {
    const navigated: string[] = [];
    const view = await mount(menu(navigated, [ferret('f-1', '/work/ferretry', { name: 'hayden' })]));
    await open(view);
    await interact(() =>
      must(view.container.querySelector('[data-menu-key=""]'), 'A new ferret').dispatchEvent(clickEvent()),
    );
    expect(newFerretHandoff.peek('workstation')).toBe(WORDS);
    expect(navigated).toEqual(['/d/workstation/new?folder=%2Fwork%2Fferretry']);
    await view.unmount();
  });

  it('a chosen ferret opens its chat and its words are kept for ITS box through Conversation, once; nothing else is sent', async () => {
    kept.length = 0;
    const navigated: string[] = [];
    const view = await mount(menu(navigated, [ferret('f-1', '/work/ferretry', { name: 'hayden' })]));
    await open(view);
    await interact(() =>
      must(view.container.querySelector('[data-menu-key="f-1"]'), 'the ferret row').dispatchEvent(clickEvent()),
    );
    expect(navigated).toEqual(['/d/workstation/ferrets/f-1/chat']);
    expect(kept).toEqual([['f-1', WORDS]]);
    await view.unmount();
  });
});
