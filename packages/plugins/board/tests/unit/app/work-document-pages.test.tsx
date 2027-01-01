import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { installManualClock, interact, type ManualClock, type Mounted, mount, must } from '@ferretry/app/testing';
import { type ReactElement, useState } from 'react';
import { useDocPlace } from '../../../app/hooks/use-doc-place.ts';
import { WorkDocument, type WorkDocumentPage } from '../../../app/views/detail/work-document.tsx';
import { GARDEN, manyPages } from '../../support/app/garden-pages.ts';

/**
 * A DOCUMENT OF SEVERAL PAGES: one page has none of it; the list, the search, Previous and Next, the menu of a narrow view, and where the
 * reader stands after each step. (Which of the list's two places is in sight is the stylesheet's, seen in `design-pages.visual.test.ts`.)
 */

let view: Mounted | null = null;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  clock.restore();
});
const show = async (element: ReactElement): Promise<HTMLElement> => {
  view = await mount(element);
  return view.container;
};
const find = <T extends HTMLElement = HTMLElement>(selector: string): T =>
  must(document.querySelector<T>(selector), selector);
const press = async (element: HTMLElement): Promise<void> => await interact(() => element.click());
const openPage = (): string | undefined => find('.fy-work-doc').dataset.docPage;
const type = async (words: string): Promise<void> => {
  const field = find<HTMLInputElement>('nav.fy-work-doc__pages input');
  await interact(() => {
    const set = must(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set, 'value setter');
    set.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // The field waits a moment after the last letter before it searches.
  await interact(() => clock.advance(200));
};

/** A host that holds the open page as the side panel does, in a box that scrolls. */
function Host({ pages, first }: { readonly pages: readonly WorkDocumentPage[]; readonly first?: string }) {
  const place = useDocPlace(false);
  return (
    <div data-scroller="" style={{ overflowY: 'auto' }}>
      <WorkDocument
        before={place.before === undefined ? undefined : { ...place.before, page: place.before.page ?? first }}
        onPage={place.open}
        page={place.page ?? first}
        pageHref={id => `/task/C12?page=${id}`}
        pages={pages}
        state="waits"
        task="C12"
        version={3}
      />
    </div>
  );
}

describe('a document of one page', () => {
  it('is its text: no list, no search, no menu, no steps', async () => {
    const root = await show(
      <WorkDocument pages={[{ id: 'spec', title: 'Spec', markdown: 'words' }]} state="waits" task="C12" version={3} />,
    );
    expect(root.querySelector('nav, input, .fy-work-doc__bar, .fy-work-doc__steps, .fy-work-doc__back')).toBeNull();
    expect(find('.fy-work-doc').hasAttribute('data-pages')).toBe(false);
    expect(find('.fy-work-doc__text').hasAttribute('tabindex')).toBe(false);
    expect(root.textContent).toContain('words');
  });
});

describe('a document of several pages', () => {
  it('draws the open page alone, and says where in the document it is', async () => {
    const root = await show(<Host pages={manyPages(40)} />);
    expect(root.querySelectorAll('.fy-work-doc__text')).toHaveLength(1);
    expect(root.querySelectorAll('[data-fy-work-prose]')).toHaveLength(1);
    expect(find('.fy-work-doc__count').textContent).toBe('1 of 40');
    expect(root.querySelectorAll('.fy-work-doc__page')).toHaveLength(40);
    expect(find('.fy-work-doc__here').textContent).toBe('Page 1');
  });

  it('shows the name of a page without the marks it was typed with', async () => {
    const pages = [
      { id: 'a', title: 'The **wet** bed', markdown: 'words' },
      { id: 'b', title: 'Then `beds.md`', markdown: 'words' },
    ];
    const root = await show(<Host pages={pages} />);
    expect(find('.fy-work-doc__here').textContent).toBe('The wet bed');
    expect(root.textContent).not.toMatch(/\*\*|`/u);
  });

  it('shows the groups, what is new or changed, and which page is open', async () => {
    await show(<Host first="when" pages={GARDEN} />);
    expect([...document.querySelectorAll('.fy-work-doc__group-name')].map(name => name.textContent)).toEqual([
      'Start',
      'The rules',
      'The screens',
      'Later',
    ]);
    expect(find('[data-page="when"]').getAttribute('aria-current')).toBe('page');
    expect(find('[data-page="when"]').textContent).toBe('When it waterschanged');
    expect(find('[data-page="too-dry"]').textContent).toBe('Too drynew');
    expect(find('.fy-work-doc__here').textContent).toBe('When it waterschanged');
    expect(find('.fy-work-doc__count').textContent).toBe('4 of 9');
  });

  it('opens a page from the menu’s panel, which closes; the panel closes with Escape too', async () => {
    await show(<Host pages={GARDEN} />);
    const menu = find('.fy-work-doc__menu');
    expect(menu.getAttribute('aria-label')).toBe('All pages');
    await press(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    const panel = find('[role="dialog"]');
    expect(panel.closest('.fy-dialog')?.getAttribute('data-variant')).toBe('left');
    await press(must(panel.querySelector<HTMLElement>('[data-page="rain"]'), 'rain'));
    expect(openPage()).toBe('rain');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await press(menu);
    await interact(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(openPage()).toBe('rain');
  });

  it('goes on with Next and back with Previous, each by the page’s name, in the order of the list', async () => {
    await show(<Host first="when" pages={GARDEN} />);
    expect(find('[data-step="Previous"]').textContent).toContain('Words we use');
    await press(find('[data-step="Next"]'));
    expect(openPage()).toBe('rain');
    await press(find('[data-step="Previous"]'));
    expect(openPage()).toBe('when');
  });

  it('has no Previous on the first page and no Next on the last', async () => {
    await show(<Host pages={GARDEN} />);
    expect(document.querySelector('[data-step="Previous"]')).toBeNull();
    await press(find('[data-page="more-gardens"]'));
    expect(document.querySelector('[data-step="Next"]')).toBeNull();
  });

  it('leads back to the page before, at the place where the reader stood', async () => {
    await show(<Host first="when" pages={GARDEN} />);
    const scroller = find('[data-scroller]');
    expect(document.querySelector('.fy-work-doc__back')).toBeNull();
    scroller.scrollTop = 420;
    await press(find('[data-page="rain"]'));
    expect(find('.fy-work-doc__back').textContent).toBe(' Back to When it waters');
    scroller.scrollTop = 7;
    await press(find('.fy-work-doc__back'));
    expect(openPage()).toBe('when');
    expect(scroller.scrollTop).toBe(420);
    expect(document.querySelector('.fy-work-doc__back')).toBeNull();
  });

  it('opens the next page under the head of the page around it, never behind it', async () => {
    const lands = async (head: string): Promise<number> => {
      await show(<Host first="when" pages={GARDEN} />);
      const scroller = find('[data-scroller]');
      if (head !== '') scroller.style.setProperty('--fy-head-over', head);
      scroller.scrollTop = 500;
      await press(find('[data-page="rain"]'));
      const top = scroller.scrollTop;
      await view?.unmount();
      return top;
    };
    expect((await lands('')) - (await lands('49px'))).toBe(49);
  });

  it('puts the focus on the new page when the control that was pressed is gone with the old one', async () => {
    await show(<Host first="one-bed" pages={GARDEN} />);
    const next = find('[data-step="Next"]');
    next.focus();
    await press(next);
    expect(openPage()).toBe('more-gardens');
    expect(document.activeElement).toBe(find('.fy-work-doc__text'));
  });

  it('draws a text with a script as text', async () => {
    const root = await show(
      <Host pages={[{ id: 'a', title: 'A', markdown: '<script>window.bad = 1</script>' }, ...GARDEN]} />,
    );
    expect(root.querySelector('script')).toBeNull();
    expect(root.textContent).toContain('window.bad = 1');
  });
});

describe('the search in a document', () => {
  it('finds a word, says how much it found, and opens the page at the heading', async () => {
    await show(<Host pages={GARDEN} />);
    await type('two forecasts');
    expect(find('.fy-doc-list__said').textContent).toBe('1 place');
    const hit = find('.fy-doc-hit');
    expect(hit.textContent).toContain('How we know');
    expect(hit.querySelector('mark')?.textContent).toBe('two forecasts');
    await press(hit);
    expect(openPage()).toBe('rain');
  });

  it('counts, and says in words when nothing is found', async () => {
    await show(<Host pages={GARDEN} />);
    await type('likely');
    expect(find('.fy-doc-list__said').textContent).toBe('2 places');
    await type('snow');
    expect(find('.fy-doc-list__said').textContent).toBe('Nothing here says “snow”.');
  });

  it('says how many pages it has read, finds a word in the one that came last, and says when a page could not be read', async () => {
    const all = manyPages(6);
    let arrive: (next: readonly WorkDocumentPage[]) => void = () => undefined;
    function Slow() {
      const [pages, setPages] = useState<readonly WorkDocumentPage[]>(
        all.map((page, index) => (index === 5 ? { id: page.id, title: page.title } : page)),
      );
      arrive = setPages;
      return <Host pages={pages} />;
    }
    await show(<Slow />);
    const drawn = find('.fy-work-doc__text');
    await type('lantern');
    expect(find('.fy-doc-list__said').textContent).toBe('Searching 5 of 6 pages…');
    await interact(() => arrive(all));
    expect(find('.fy-doc-list__said').textContent).toBe('1 place');
    expect(find('.fy-doc-hit').dataset.hit).toBe('page-6');
    // The page that is read stays the element it was: nothing on screen was drawn anew.
    expect(find('.fy-work-doc__text')).toBe(drawn);
    await interact(() =>
      arrive(all.map((page, index) => (index === 5 ? { id: page.id, title: page.title, body: 'no' } : page))),
    );
    expect(find('.fy-doc-list__said').textContent).toBe('Nothing here says “lantern”. 1 page could not be read.');
  });
});
