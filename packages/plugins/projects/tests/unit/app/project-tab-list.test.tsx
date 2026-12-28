/** The tab list of a project's page keeps the open tab in its own row, and never moves the page under a person who has scrolled down. */
import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { ensureDom, interact, mount, must } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { ProjectTabList } from '../../../app/features/project-page/project-tabs.tsx';
import type { ProjectTab } from '../../../app/features/project-page/tabs-model.ts';
import { clickEvent } from './support/client.ts';

ensureDom();
const putRectBack = rememberOwn(Element.prototype, 'getBoundingClientRect');
const putScrollBack = rememberOwn(Element.prototype, 'scrollIntoView');
afterEach(() => {
  putRectBack();
  putScrollBack();
});

const TABS: readonly ProjectTab[] = ['overview', 'files', 'prs'];

/** Tabs of 80 px in a row of 100 px, moved by what the row is scrolled. */
const narrowRow = (): void => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const row = this.closest('[role="tablist"]');
    if (row === null || row === this) return new DOMRect(0, 0, 100, 44);
    return new DOMRect([...row.children].indexOf(this) * 80 - row.scrollLeft, 0, 80, 44);
  };
};

/** A page that draws the list anew at every read that lands, with one tab open; `late` is what the first read adds in front of it. */
function Page({ first = 'overview', late }: { readonly first?: ProjectTab; readonly late?: ProjectTab }) {
  const [reads, setReads] = useState(0);
  const [open, setOpen] = useState(first);
  return (
    <>
      <button data-read="" onClick={() => setReads(count => count + 1)} type="button">
        a read lands
      </button>
      <ProjectTabList
        onSelect={setOpen}
        prCount={reads}
        selected={open}
        tabs={reads === 0 ? TABS.filter(tab => tab !== late) : TABS}
      />
    </>
  );
}

describe('the tab list of a project page', () => {
  it('never scrolls the page: not when it opens, not at a read that lands, not at a press', async () => {
    let asked = 0;
    Element.prototype.scrollIntoView = () => {
      asked += 1;
    };
    const mounted = await mount(<Page />);
    const read = must(mounted.container.querySelector('[data-read]'), 'the read');
    for (let count = 0; count < 3; count += 1) await interact(() => read.dispatchEvent(clickEvent()));
    await interact(() =>
      must(mounted.container.querySelector('[data-project-tab="prs"]'), 'PRs').dispatchEvent(clickEvent()),
    );
    expect(mounted.container.querySelector('[data-project-tab-count]')?.textContent).toBe('3');
    expect(asked).toBe(0);
    await mounted.unmount();
  });

  it('brings the open tab into its own row: to the right when it is cut there, to the left when it is cut there', async () => {
    narrowRow();
    const mounted = await mount(<Page />);
    const row = must(mounted.container.querySelector('[role="tablist"]'), 'the row');
    const press = async (tab: ProjectTab) =>
      await interact(() =>
        must(mounted.container.querySelector(`[data-project-tab="${tab}"]`), tab).dispatchEvent(clickEvent()),
      );
    expect(row.scrollLeft).toBe(0);
    await press('prs');
    expect(row.scrollLeft).toBe(140);
    await press('files');
    expect(row.scrollLeft).toBe(80);
    await mounted.unmount();
  });

  it('keeps the open tab in its row when a tab comes later in front of it', async () => {
    narrowRow();
    const mounted = await mount(<Page first="prs" late="files" />);
    const row = must(mounted.container.querySelector('[role="tablist"]'), 'the row');
    expect(row.scrollLeft).toBe(60);
    await interact(() => must(mounted.container.querySelector('[data-read]'), 'the read').dispatchEvent(clickEvent()));
    expect(row.scrollLeft).toBe(140);
    await mounted.unmount();
  });
});
