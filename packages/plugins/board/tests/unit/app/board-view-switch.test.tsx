/**
 * THE BOARD | LIST SWITCH on the board page: remembered per device, an address wins and writes nothing, the phone starts on
 * the List, Tree / Dependencies / Archive are visits under "More views" with a way back.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { BOARD_VIEW_KEY, BoardViewMemory } from '../../../app/lib/board-view-memory.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const NOW = Date.parse('2026-08-01T12:00:00.000Z');

const storageOf = (chosen?: string) => {
  const values = new Map<string, string>(chosen === undefined ? [] : [[BOARD_VIEW_KEY, chosen]]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

const draw = async (opts: { phone?: boolean; search?: string; chosen?: string }) => {
  const seen: { readonly laneIds: readonly string[] | null }[] = [];
  const storage = storageOf(opts.chosen);
  const writes: string[] = [];
  const queries: unknown[] = [];
  const store = new DaemonBoardStore(
    fakePort(
      servedBoard(async (_daemon, query) => {
        queries.push(query);
        seen.push({ laneIds: (query as { laneIds?: readonly string[] | null }).laneIds ?? null });
        return boardAnswer([boardTask('F1', { laneId: 'new', lane: 'new', title: 'One' })], { projectId: PROJECT });
      }),
    ),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={NOW}
      onNavigate={() => undefined}
      onSearch={next => void writes.push(next)}
      phone={opts.phone ?? false}
      search={opts.search ?? ''}
      store={store}
      viewMemory={new BoardViewMemory(storage)}
    />,
  );
  await settleUntil(() => queries.length > 0, 'the first read', interact);
  return { root: view.container, storage, writes, seen };
};

const page = (root: HTMLElement) => must(root.querySelector('.fy-board'), 'the board page');
const pressed = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-view-tab]')]
    .filter(button => button.getAttribute('aria-pressed') === 'true')
    .map(button => button.getAttribute('data-view-tab'));
const press = async (root: HTMLElement, selector: string) =>
  await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());

describe('the lane under the phone strip', () => {
  it('narrows the read on the Board only: in the List, ?at=doing reads every lane, so nothing waiting for the owner is hidden', async () => {
    const list = await draw({ phone: true, search: 'at=doing&view=list' });
    expect(list.seen.length).toBeGreaterThan(0);
    expect(list.seen.every(query => query.laneIds === null)).toBe(true);
    await view?.unmount();
    const board = await draw({ phone: true, search: 'at=doing&view=kanban' });
    expect(board.seen.some(query => query.laneIds?.join() === 'doing')).toBe(true);
  });
});

describe('Board | List', () => {
  it('a wide screen that never chose starts on the Board, with the two halves named Board and List', async () => {
    const { root } = await draw({});
    expect(page(root).getAttribute('data-view')).toBe('kanban');
    expect(pressed(root)).toEqual(['kanban']);
    expect(must(root.querySelector('[data-view-tab="kanban"]'), 'Board').textContent).toBe('Board');
    expect(must(root.querySelector('[data-view-tab="list"]'), 'List').textContent).toBe('List');
    expect(root.querySelector('[data-view-tab="tree"]')).toBeNull();
  });

  it('a phone that never chose starts on the List', async () => {
    const { root } = await draw({ phone: true });
    expect(page(root).getAttribute('data-view')).toBe('list');
    expect(pressed(root)).toEqual(['list']);
  });

  it('what a device chose is kept and wins on either screen size', async () => {
    const phone = await draw({ phone: true, chosen: 'kanban' });
    expect(page(phone.root).getAttribute('data-view')).toBe('kanban');
    await view?.unmount();
    const wide = await draw({ chosen: 'list' });
    expect(page(wide.root).getAttribute('data-view')).toBe('list');
  });

  it('choosing a half remembers it on the device and drops the address’s own view', async () => {
    const { root, storage, writes } = await draw({ search: 'view=tree' });
    await press(root, '[data-view-tab="list"]');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
    expect(writes.at(-1)).toBe('');
  });

  it('an address names the view and changes nothing that is remembered', async () => {
    const { root, storage } = await draw({ search: 'view=list', chosen: 'kanban' });
    expect(page(root).getAttribute('data-view')).toBe('list');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('kanban');
    const tree = await draw({ search: 'view=tree' });
    expect(tree.storage.values.has(BOARD_VIEW_KEY)).toBe(false);
  });

  it('Tree, Dependencies and Archive are visits: opened from More views, written to the address only', async () => {
    const { root, storage, writes } = await draw({ chosen: 'list' });
    await press(root, '[data-board-more-views]');
    const names = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')].map(
      item => item.textContent ?? '',
    );
    expect(names.join(' ')).toContain('Tree');
    expect(names.join(' ')).toContain('Dependencies');
    expect(names.join(' ')).toContain('Archive');
    await interact(() =>
      must(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find(item =>
          (item.textContent ?? '').includes('Tree'),
        ),
        'the Tree item',
      ).click(),
    );
    expect(writes.at(-1)).toBe('view=tree');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
  });

  it('while another view is open neither half is chosen, its name stands beside the switch, and a cross goes back', async () => {
    const { root, storage, writes } = await draw({ search: 'view=archive', chosen: 'list' });
    expect(pressed(root)).toEqual([]);
    expect(must(root.querySelector('[data-board-other-view]'), 'the open view').textContent).toContain('Archive');
    const back = must(root.querySelector('[data-board-view-back]'), 'the way back');
    expect(back.getAttribute('aria-label')).toBe('Back to List');
    await interact(() => (back as HTMLElement).click());
    expect(writes.at(-1)).toBe('');
    expect(storage.values.get(BOARD_VIEW_KEY)).toBe('list');
  });

  it('is reachable by name: a labelled group, buttons that say whether they are pressed, a labelled menu button', async () => {
    const { root } = await draw({});
    expect(must(root.querySelector('.fy-board__views'), 'the switch').getAttribute('aria-label')).toBe('Board view');
    expect(root.querySelector('[data-view-tab="kanban"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-view-tab="list"]')?.getAttribute('aria-pressed')).toBe('false');
    const more = must(root.querySelector('[data-board-more-views]'), 'More views');
    expect(more.getAttribute('aria-label')).toBe('More views');
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
  });

  it('the same three-part switch in the phone bar', async () => {
    const { root } = await draw({ phone: true });
    expect(root.querySelectorAll('.fy-board__phone-bar [data-view-tab]')).toHaveLength(3);
  });
});

describe('the switch on a phone is never the piece that is cut', () => {
  it('keeps its width in the sideways-scrolling phone bar and both halves are 44 px to press (the stylesheet says so; the picture at 390 shows it)', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    expect(css).toMatch(/\.fy-board__phone-bar \.fy-board__switch \{\s*flex: none;/u);
    expect(css).toMatch(/\.fy-board\[data-phone\] \.fy-board__phone-bar \.fy-board__view,[\s\S]*?min-height: 44px;/u);
  });
});

describe('a narrow List row stays two lines high', () => {
  it('takes the touch height off the link inside the narrow row (the row is the target; a picture at 390 shows 52 to 56 px, not 79)', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    const narrow = css.slice(css.indexOf('@container board-list (max-width: 639px)'));
    expect(narrow).toMatch(/:root a\.fy-board-list__link\[data-list-link\] \{\s*min-height: 0;/u);
  });
});

describe('a narrow List row draws the tag and the small word side by side', () => {
  it('keeps both in one place of their own (a blocked task that waits for the owner draws both, neither lies on the other, and the phone hides nothing the wide form shows)', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    const narrow = css.slice(css.indexOf('@container board-list (max-width: 639px)'));
    expect(narrow).toMatch(/\.fy-board-list__marks \{\s*display: flex;\s*grid-area: marks;/u);
    expect(narrow).toMatch(/padding-block: 4px;/u);
    expect(narrow).toContain("'. who marks marks'");
    expect(narrow).not.toMatch(/\.fy-board-list__tag \+ \.fy-board-list__word/u);
  });
});

describe('a wide List row gives the tag and the small word a fixed column each', () => {
  it('so a badge stays where it is when a word stands beside it', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    expect(css).toMatch(/grid-template-columns: 16px minmax\(0, 1fr\) 6rem 5\.5rem 120px 56px;/u);
  });
});

describe('the small word "blocked" is readable on the light ground', () => {
  it('is the status colour darkened toward the text colour (measured 6.0 : 1 and more on the cream of the light theme, the rule is 4.5 : 1)', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.fy-board-list__word\[data-word='blocked'\] \{[^}]*color: color-mix\(in srgb, var\(--warn\) 65%, var\(--fg\)\);/u,
    );
  });
});

describe('a List title may take two lines at the narrowest width', () => {
  it('clamps to two lines inside a container of at most 360 px', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    expect(css).toMatch(
      /@container board-list \(max-width: 360px\) \{\s*\.fy-board-list__title \{[^}]*-webkit-line-clamp: 2;/u,
    );
  });
});

describe('a List group head sticks at the very top of the scrolling part', () => {
  it('pays back the page top padding (sticky measures from the content edge), as the phone strip does, and pays back none inside a project page', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    expect(css).toMatch(/\.fy-board-list__head \{[^}]*top: calc\(var\(--fy-board-pad-top, 0px\) \* -1\);/u);
    expect(css).toMatch(/\.fy-board \{[^}]*--fy-board-pad-top: var\(--gap-md\);\s*padding: var\(--fy-board-pad-top\)/u);
    expect(css).toMatch(/\.fy-board\[data-pinned\] \{\s*--fy-board-pad-top: 0px;/u);
  });
});

describe('a wide List row keeps every part in its own column', () => {
  it('places sign, link, tag, word, who and age in columns 1 to 6, so who and age stand at the right edge with or without a tag', async () => {
    const css = await Bun.file(new URL('../../../app/views/board.css', import.meta.url)).text();
    const wide = css.slice(0, css.indexOf('@container board-list (max-width: 639px)'));
    const columns = ['sign', 'link', 'tag', 'word', 'who', 'age'];
    columns.forEach((part, at) => {
      expect(wide).toMatch(new RegExp(`\\.fy-board-list__${part} \\{\\s*grid-column: ${String(at + 1)};`, 'u'));
    });
  });
});
