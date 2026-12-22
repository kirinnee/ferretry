/**
 * THE CLEAN-UP RUN'S FERRET LINK opens its ferret through the shell's router, never by loading the page again. (A helper's name on
 * the Pack page does the same and is held by pack-view/pack-links.test.tsx, with the "Leave without saving?" question.)
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { act } from 'react';
import { type Mounted, mount } from '../support/dom.ts';
import { ChatShell as Shell } from '../support/chat-shell.tsx';
import { PACK_NOW } from '../support/pack-fixtures.ts';
import { steeredClock } from '../support/timers.ts';
import { mockUi, testClock } from '../support/ui-doubles.tsx';

mockUi();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
  window.history.pushState({}, '', '/');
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
