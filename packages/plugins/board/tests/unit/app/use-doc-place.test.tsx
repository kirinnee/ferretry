/** WHICH PAGE IS OPEN: in the address where the document has the screen to itself, held in the view everywhere else. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { Dialog } from '@ferretry/app/ui';
import { useState } from 'react';
import { useDocPlace } from '../../../app/hooks/use-doc-place.ts';

ensureDom();

const PATH = '/d/garden/task/F1';
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.history.pushState(null, '', '/');
});

/** A document's page and its list, as the document view uses them: a press in the list closes it and opens the page. */
function Doc({ inAddress }: { readonly inAddress: boolean }) {
  const place = useDocPlace(inAddress);
  const [listed, setListed] = useState(false);
  const button = (id: string, from: string) => (
    <button
      data-go={`${from}-${id}`}
      onClick={() => {
        setListed(false);
        place.open(id);
      }}
      type="button"
    >
      {id}
    </button>
  );
  return (
    <div>
      <output
        data-page={place.page ?? 'first'}
        data-before={place.before === undefined ? 'none' : (place.before.page ?? 'first')}
      />
      {button('rain', 'text')}
      {button('today', 'text')}
      <button data-list onClick={() => setListed(true)} type="button">
        Pages
      </button>
      <button data-back onClick={place.before?.back} type="button">
        Back
      </button>
      <Dialog closeLabel="Close" onClose={() => setListed(false)} open={listed} title="Pages" variant="left">
        {button('beds', 'list')}
      </Dialog>
    </div>
  );
}
const at = (): string | undefined => must(document.querySelector<HTMLElement>('[data-page]'), 'the page').dataset.page;
const before = (): string | undefined => document.querySelector<HTMLElement>('[data-page]')?.dataset.before;
const press = async (selector: string): Promise<void> =>
  await interact(() => must(document.querySelector<HTMLElement>(selector), selector).click());
const stands = async (page: string): Promise<void> =>
  await settleUntil(
    () => at() === page,
    () => `${page}; it is ${at()} at ${window.location.href}`,
    interact,
  );
const start = async (search = '', inAddress = true): Promise<void> => {
  window.history.pushState(null, '', `${PATH}${search}`);
  view = await mount(
    <RouterProvider>
      <Doc inAddress={inAddress} />
    </RouterProvider>,
  );
};

describe('the open page of a document', () => {
  it('stands in the address beside what was there, so a cold link opens it and Back leads to the page before', async () => {
    await start('?tab=design');
    expect(at()).toBe('first');
    await press('[data-go="text-rain"]');
    await stands('rain');
    expect(window.location.search).toBe('?tab=design&page=rain');
    // The address remembers the way back: the view draws none of its own.
    expect(before()).toBe('none');
    await press('[data-go="text-today"]');
    await stands('today');
    await interact(() => window.history.back());
    await stands('rain');
    await interact(() => window.history.back());
    await stands('first');
    expect(window.location.search).toBe('?tab=design');
    await view?.unmount();
    await start('?tab=design&page=today');
    expect(at()).toBe('today');
  });

  it('goes one step from the page that was read when the page is chosen in the list, which had its own step', async () => {
    await start('?page=rain');
    await press('[data-list]');
    await press('[data-go="list-beds"]');
    await stands('beds');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await interact(() => window.history.back());
    await stands('rain');
  });

  it('still opens a page after a reload with the list open', async () => {
    window.history.pushState({ fyBackDismiss: 'a-list-of-before' }, '', PATH);
    view = await mount(
      <RouterProvider>
        <Doc inAddress />
      </RouterProvider>,
    );
    await press('[data-go="text-rain"]');
    await stands('rain');
  });

  it('is held in the view beside a chat: the address stays, and the way back is given', async () => {
    await start('?panel=tasks', false);
    await press('[data-go="text-rain"]');
    expect([at(), before()]).toEqual(['rain', 'first']);
    await press('[data-go="text-today"]');
    expect([at(), before()]).toEqual(['today', 'rain']);
    expect(window.location.search).toBe('?panel=tasks');
    await press('[data-back]');
    expect([at(), before()]).toEqual(['rain', 'first']);
    await press('[data-back]');
    expect([at(), before()]).toEqual(['first', 'none']);
  });

  it('is held in the view where there is no router at all', async () => {
    view = await mount(<Doc inAddress />);
    await press('[data-go="text-rain"]');
    expect([at(), before()]).toEqual(['rain', 'first']);
  });
});
