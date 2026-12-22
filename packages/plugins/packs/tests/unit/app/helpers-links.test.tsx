import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { UnsavedChangesGuard, useReportUnsaved } from '@ferretry/app';
import { act, type ComponentType } from 'react';
import { type Mounted, mount } from '../support/dom.ts';
import { ChatShell as Shell, chatRoutes as routes } from '../support/chat-shell.tsx';
import { mockupPack, PACK_NOW } from '../support/pack-fixtures.ts';
import { steeredClock } from '../support/timers.ts';
import { mockUi, testClock } from '../support/ui-doubles.tsx';

mockUi();
const { createPanel } = await import('../../../app/views/helpers-panel.tsx');

/**
 * A HELPER'S NAME OPENS ITS FERRET WITHOUT LOADING THE PAGE AGAIN. The row once did `location.assign('/ferret/<id>')`: that is no
 * page of the app, so the whole app reloaded (to the landing page) and a voice call died. Here the panel is drawn under the
 * shell's REAL router and route table; a value kept in memory must survive the press, and the address must be a page the
 * route table itself parses.
 */
const draw = (screens = true) => {
  const client = { daemon: 'laptop', call: async () => mockupPack() };
  const Panel = createPanel(client as never) as unknown as ComponentType<{ subject?: string }>;
  return (
    <Shell screens={screens}>
      <Panel subject="f-mara" />
    </Shell>
  );
};
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>(done => setTimeout(done, 5));
  });
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
  window.history.pushState({}, '', '/');
});

describe('a helper row opens its ferret through the router', () => {
  it('goes to the chat page, and the page is NOT loaded again', async () => {
    const reload = spyOn(window.location, 'assign').mockImplementation(() => undefined);
    const memory = window as unknown as { __kept?: string };
    memory.__kept = 'a call in progress';
    view = await mount(draw());
    await settle();
    await act(async () => {
      view?.container.querySelector<HTMLElement>('[data-helper-open="f-tobi"]')?.click();
    });
    expect(window.location.pathname).toBe('/d/laptop/ferrets/f-tobi/chat');
    expect(routes.parse(window.location.pathname)).toMatchObject({ kind: 'screen', params: { ferret: 'f-tobi' } });
    expect(reload).not.toHaveBeenCalled();
    expect(memory.__kept).toBe('a call in progress');
    reload.mockRestore();
  });

  it('is a real link: its address can be copied or opened in a new tab', async () => {
    view = await mount(draw());
    await settle();
    const link = view.container.querySelector('[data-helper-open="f-tobi"]');
    expect(link?.tagName).toBe('A');
    expect(link?.getAttribute('href')).toBe('/d/laptop/ferrets/f-tobi/chat');
  });

  it('shows the name as plain text when the shell has no page for a ferret, never a dead press', async () => {
    view = await mount(draw(false));
    await settle();
    expect(view.container.querySelector('[data-helper="f-tobi"]')?.textContent).toContain('tobi');
    expect(view.container.querySelector('[data-helper-open]')).toBeNull();
  });
});

describe('the clean-up run’s ferret link', () => {
  it('opens through the router too, not a dead address', async () => {
    const { CleanUpJobCard } = await import('../../../app/features/pack/clean-up-review.tsx');
    const { RUNNING_JOB } = await import('../support/pack.ts');
    view = await mount(
      <Shell>
        <CleanUpJobCard daemon="laptop" job={RUNNING_JOB} nowMs={Date.parse(RUNNING_JOB.startedAt)} readError={null} />
      </Shell>,
    );
    const link = view.container.querySelector<HTMLAnchorElement>('[data-clean-up-ferret]');
    expect(link?.getAttribute('href')).toBe(`/d/laptop/ferrets/${RUNNING_JOB.ferret}/chat`);
    await act(async () => {
      link?.click();
    });
    expect(window.location.pathname).toBe(`/d/laptop/ferrets/${RUNNING_JOB.ferret}/chat`);
  });

  it('draws no link when the shell has no page for the ferret', async () => {
    const { CleanUpJobCard } = await import('../../../app/features/pack/clean-up-review.tsx');
    const { RUNNING_JOB } = await import('../support/pack.ts');
    view = await mount(
      <Shell screens={false}>
        <CleanUpJobCard daemon="laptop" job={RUNNING_JOB} nowMs={Date.parse(RUNNING_JOB.startedAt)} readError={null} />
      </Shell>,
    );
    expect(view.container.querySelector('[data-clean-up-ferret]')).toBeNull();
  });
});

/** A form on the page that holds typed words: it reports itself unsaved, as the routing card does. */
function DirtyForm() {
  useReportUnsaved(true);
  return <p>typed words</p>;
}

describe('leaving with unsaved words', () => {
  it('asks before a helper row leaves, and Stay keeps the page; Leave goes', async () => {
    view = await mount(
      <UnsavedChangesGuard>
        <DirtyForm />
        {draw()}
      </UnsavedChangesGuard>,
    );
    await settle();
    await act(async () => {
      view?.container.querySelector<HTMLElement>('[data-helper-open="f-tobi"]')?.click();
    });
    expect(document.body.textContent).toContain('Leave without saving?');
    expect(window.location.pathname, 'nothing left yet').toBe('/');
    const press = async (word: string) =>
      act(async () => {
        [...document.body.querySelectorAll<HTMLElement>('button')].find(button => button.textContent === word)?.click();
      });
    await press('Stay');
    expect(window.location.pathname).toBe('/');
    await act(async () => {
      view?.container.querySelector<HTMLElement>('[data-helper-open="f-tobi"]')?.click();
    });
    await press('Leave');
    expect(window.location.pathname).toBe('/d/laptop/ferrets/f-tobi/chat');
  });
});
