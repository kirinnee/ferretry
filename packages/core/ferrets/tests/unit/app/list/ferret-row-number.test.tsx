/**
 * THE NUMBER ON A FERRET'S ROW (lizzette via maleigha, 2026-12-26): where the Agenda says where a press goes (`needsYou.first`, asked AT the press), the
 * number is a link of its own BESIDE the row's link (never inside it), with the chat's address; a plain press goes to that item over the ferret's chat,
 * and Ctrl, Cmd, Shift, Alt keep what a browser does with the row's link. No function: the number stays text, as before.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { useState } from 'react';
import { FerretRow } from '../../../../app/features/list/ferret-row.tsx';
import { RowMenuContext } from '../../../../app/features/list/row-menu-context.ts';
import type { FerretNeedsYou } from '../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { summary as ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const href = (daemon: unknown, plugin: unknown, screen: unknown, params?: Record<string, string>): string => {
  const { ferret, ask } = params ?? {};
  return `/d/${String(daemon)}/${String(plugin)}/${String(screen)}/${ferret}/${ask}`;
};

const entry = (first?: FerretNeedsYou['first'], count = 3): FerretNeedsYou => ({
  count,
  latestAt: '2026-08-01T12:00:00.000Z',
  ask: 'Which branch?',
  ...(first === undefined ? {} : { first }),
});

const draw = async (needsYou: FerretNeedsYou, over: { readonly active?: boolean; readonly navigate?: false } = {}) => {
  const went: string[] = [];
  mounted = await mount(
    <ScreenHrefProvider href={href as never}>
      <ul>
        <FerretRow
          active={over.active ?? false}
          daemon="alpha"
          ferret={ferretSummary('p', { title: 'Parked' })}
          needsYou={needsYou}
          {...(over.navigate === false ? {} : { onNavigate: (to: string) => went.push(to) })}
        />
      </ul>
    </ScreenHrefProvider>,
  );
  return { went, root: mounted.container };
};
const target = { plugin: 'agenda', screen: 'agenda-ask', params: { ferret: 'p', ask: 'A7' } };
const press = (root: Element, init: MouseEventInit = {}) =>
  interact(() => {
    must(root.querySelector('[data-sbar-number-link]'), 'the number link').dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }),
    );
  });

describe('the number on a ferret row', () => {
  it('is a link of its own beside the row link, never inside it, with the chat’s address and its own spoken name', async () => {
    const { root } = await draw(entry(() => target));
    const link = must(root.querySelector('[data-sbar-number-link]'), 'the number link');
    expect(link.tagName).toBe('A');
    expect(link.closest('[data-sbar-session]'), 'not inside the row’s link').toBeNull();
    expect(link.getAttribute('href')).toMatch(/\/ferrets\/p\/chat$|chat/u);
    expect(link.textContent).toBe('3 open items, open the first');
  });

  it('says "1 open item" for one', async () => {
    const { root } = await draw(entry(() => target, 1));
    expect(root.querySelector('[data-sbar-number-link]')?.textContent).toBe('1 open item, open the first');
  });

  it('a plain press opens the chat of THIS ferret and then the item over it (the chat stands under the item)', async () => {
    const { root, went } = await draw(entry(() => target));
    await press(root);
    expect(went).toHaveLength(2);
    expect(went[0]).toMatch(/chat/u);
    expect(went[1]).toBe('/d/alpha/agenda/agenda-ask/p/A7');
  });

  it('on the ferret’s own open chat a plain press opens only the item', async () => {
    const { root, went } = await draw(
      entry(() => target),
      { active: true },
    );
    await press(root);
    expect(went).toEqual(['/d/alpha/agenda/agenda-ask/p/A7']);
  });

  it('is asked AT the press: nothing left (answered or put off elsewhere meanwhile) opens the chat, never an empty window', async () => {
    let calls = 0;
    const { root, went } = await draw(
      entry(() => {
        calls += 1;
        return undefined;
      }),
    );
    expect(calls, 'not asked while drawing').toBe(0);
    await press(root);
    expect(calls).toBe(1);
    expect(went).toHaveLength(1);
    expect(went[0]).toMatch(/chat/u);
  });

  it('Ctrl, Cmd, Shift and Alt keep what a browser does with a link: nothing is taken, the function is not asked', async () => {
    let calls = 0;
    const { root, went } = await draw(
      entry(() => {
        calls += 1;
        return target;
      }),
    );
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
      await press(root, init);
    expect(went).toEqual([]);
    expect(calls).toBe(0);
  });

  it('is text, as before, where no function is given or the page cannot step its router', async () => {
    const plain = await draw(entry(undefined));
    expect(plain.root.querySelector('[data-sbar-number-link]')).toBeNull();
    expect(plain.root.querySelector('[data-sbar-unread]')?.textContent).toBe('3');
    await mounted?.unmount();
    const norouter = await draw(
      entry(() => target),
      { navigate: false },
    );
    expect(norouter.root.querySelector('[data-sbar-number-link]')).toBeNull();
  });

  it('a right press on the number is the row’s own: its menu is asked for, not the browser’s', async () => {
    const asked: string[] = [];
    mounted = await mount(
      <RowMenuContext value={request => asked.push(request.ferret.id)}>
        <ScreenHrefProvider href={href as never}>
          <ul>
            <FerretRow
              active={false}
              daemon="alpha"
              ferret={ferretSummary('p', { title: 'Parked' })}
              needsYou={entry(() => target)}
              onNavigate={() => undefined}
            />
          </ul>
        </ScreenHrefProvider>
      </RowMenuContext>,
    );
    await interact(() => {
      must(mounted?.container.querySelector('[data-sbar-number-link]'), 'the number link').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 4, clientY: 4 }),
      );
    });
    expect(asked).toEqual(['p']);
  });
});

describe('a press anywhere on the row', () => {
  const pressRow = (root: Element, init: MouseEventInit = {}) =>
    interact(() => {
      must(root.querySelector('[data-sbar-session]'), 'the row').dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }),
      );
    });

  it('opens the chat with the first waiting item over it, as its number does', async () => {
    const { root, went } = await draw(entry(() => target));
    await pressRow(root);
    expect(went).toHaveLength(2);
    expect(went[0]).toMatch(/chat/u);
    expect(went[1]).toBe('/d/alpha/agenda/agenda-ask/p/A7');
  });

  it('draws the chat before the item comes, so the item stands over the chat and closing it leaves you there', async () => {
    const drawn: string[] = [];
    const Page = () => {
      const [at, go] = useState('/the-list');
      drawn.push(at);
      return (
        <ScreenHrefProvider href={href as never}>
          <ul>
            <FerretRow
              active={false}
              daemon="alpha"
              ferret={ferretSummary('p', { title: 'Parked' })}
              needsYou={entry(() => target)}
              onNavigate={go}
            />
          </ul>
        </ScreenHrefProvider>
      );
    };
    for (const where of ['[data-sbar-session]', '[data-sbar-number-link]']) {
      drawn.length = 0;
      mounted = await mount(<Page />);
      const pressed = must(mounted.container.querySelector(where), where);
      await interact(() => {
        pressed.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      });
      const stops = drawn.filter((each, at) => each !== drawn[at - 1]);
      expect(stops).toEqual([
        '/the-list',
        expect.stringMatching(/chat/u),
        '/d/alpha/agenda/agenda-ask/p/A7',
      ] as string[]);
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it('on the open chat of the ferret opens the item alone', async () => {
    const { root, went } = await draw(
      entry(() => target),
      { active: true },
    );
    await pressRow(root);
    expect(went).toEqual(['/d/alpha/agenda/agenda-ask/p/A7']);
  });

  it('with nothing that waits opens the chat', async () => {
    for (const needs of [entry(undefined), entry(() => undefined)]) {
      const { root, went } = await draw(needs);
      await pressRow(root);
      expect(went).toHaveLength(1);
      expect(went[0]).toMatch(/chat/u);
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('with Ctrl, Cmd, Shift or Alt is the browser’s: a new tab, the chat', async () => {
    const { root, went } = await draw(entry(() => target));
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }])
      await pressRow(root, init);
    expect(went).toEqual([]);
  });
});
