/** THE LIST UNDER A GROUP'S TAB: it opens under the tab while there is room on the page, above it when there is not (the answer buttons under the page would hide it), and scrolls in itself. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { groupTabs } from '@ferretry/core-asks/contract/v2';
import { pushEscapeLayer } from '../../../src/ui/hooks/use-dialog-focus.ts';
import { PageGroupList } from '../../../src/ui/page-group-list.tsx';
import { interact, type Mounted, mount, registerDom } from '../../support/dom.ts';

registerDom();

const FOUND = groupTabs(
  ['Plan / Costs', 'Plan / Dates', 'Plan / Risks'].map((title, index) => ({ id: `p${String(index)}`, title })),
).find(each => each.kind === 'group');
if (FOUND === undefined || FOUND.kind !== 'group') throw new Error('a group');
/** Named after the guard, so the rows below keep the narrow type. */
const GROUP = FOUND;

let view: Mounted | null = null;
const rects = new Map<string, { top: number; bottom: number; left: number }>();
const kept = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect');
beforeEach(() => {
  rects.clear();
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const own = rects.get(this.id) ?? { top: 0, bottom: 0, left: 0 };
    return {
      ...own,
      right: own.left + 80,
      width: 80,
      height: own.bottom - own.top,
      x: own.left,
      y: own.top,
      toJSON: () => ({}),
    };
  };
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 200 });
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  if (kept !== undefined) Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', kept);
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
});

/** The tab at `top`..`bottom` in a page that scrolls and ends at `pageBottom` (answer buttons stand below that). */
async function open(top: number, pageBottom: number) {
  rects.set('tab', { top, bottom: top + 40, left: 20 });
  rects.set('page', { top: 0, bottom: pageBottom, left: 0 });
  view = await mount(
    <div id="page" style={{ overflowY: 'auto' }}>
      <button id="tab" type="button">
        Plan
      </button>
      <PageGroupList
        anchorId="tab"
        group={GROUP}
        onChoose={() => undefined}
        onClose={() => undefined}
        openId={undefined}
      />
    </div>,
  );
  return view.container.querySelector('[data-pagelist]') as HTMLElement;
}

describe('where the list stands', () => {
  test('under the tab when the page has room below it', async () => {
    const list = await open(100, 700);
    expect(list.style.top).toBe('146px');
    expect(list.style.bottom).toBe('');
  });

  test('above the tab when the page ends too soon under it, even if the window goes on (the buttons stand there)', async () => {
    // window height 768 (happy-dom): the page ends at 400, the tab is at 300..340, 200 px of list do not fit under it.
    const list = await open(300, 400);
    expect(list.style.top).toBe('');
    expect(list.style.bottom).toBe(`${String(window.innerHeight - 300 + 6)}px`);
  });

  test('under the tab when there is no more room above either, and then scrolls in itself', async () => {
    const list = await open(20, 100);
    expect(list.style.top).toBe('66px');
    expect(Number.parseInt(list.style.maxHeight, 10)).toBeGreaterThanOrEqual(88);
  });
});

describe('Escape beside the list', () => {
  test('the first press closes the list and goes no further (the page under it hears nothing), the focus goes back to the tab', async () => {
    rects.set('tab', { top: 100, bottom: 140, left: 20 });
    let closed = 0;
    const under: string[] = [];
    const hear = (event: Event): void => void under.push((event as KeyboardEvent).key);
    document.addEventListener('keydown', hear);
    view = await mount(
      <div id="page" style={{ overflowY: 'auto' }}>
        <button id="tab" type="button">
          Plan
        </button>
        <PageGroupList
          anchorId="tab"
          group={GROUP}
          onChoose={() => undefined}
          onClose={() => {
            closed += 1;
          }}
          openId={undefined}
        />
      </div>,
    );
    // The page under the list (its own listener, as the item page's is) and the document, both in the bubble phase.
    view.container.addEventListener('keydown', hear);
    const row = view.container.querySelector('[data-pagelist-page]') as HTMLElement;
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await interact(() => void row.dispatchEvent(press));
    document.removeEventListener('keydown', hear);
    view.container.removeEventListener('keydown', hear);
    expect(closed).toBe(1);
    expect(press.defaultPrevented).toBe(true);
    // Neither the document's bubbling listeners nor the page's own heard it.
    expect(under).toEqual([]);
    expect(document.activeElement?.id).toBe('tab');
  });

  test('only the top layer answers: a window opened above the list keeps the key for itself', async () => {
    rects.set('tab', { top: 100, bottom: 140, left: 20 });
    let closed = 0;
    view = await mount(
      <div id="page" style={{ overflowY: 'auto' }}>
        <button id="tab" type="button">
          Plan
        </button>
        <PageGroupList
          anchorId="tab"
          group={GROUP}
          onChoose={() => undefined}
          onClose={() => {
            closed += 1;
          }}
          openId={undefined}
        />
      </div>,
    );
    const release = pushEscapeLayer({});
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await interact(() => void document.dispatchEvent(press));
    release();
    expect(closed).toBe(0);
    expect(press.defaultPrevented).toBe(false);
  });
});
