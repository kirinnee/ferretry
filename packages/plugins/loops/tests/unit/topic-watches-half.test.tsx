/** Loops' app half (Work E16): it declares no screen, and its one panel loads on first use over the machine's client. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { Component, createElement, type ReactNode, Suspense } from 'react';
import { lazyComponent } from '../../app/lazy.ts';
import app from '../../app/index.ts';
import manifest from '../../manifest.ts';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('the app half', () => {
  it('names its five panels and draws the first, lazily, from the client it was built with', async () => {
    const client = {
      call: async () => ({
        topic: { id: 'A7', title: 'A', state: 'open' },
        top: [],
        tasks: [],
        lanes: {},
        counts: { total: 0, open: 0, closed: 0 },
        todo: [],
        truncated: false,
      }),
    } as never;
    const half = app.build?.({ manifest, client });
    expect(Object.keys(half?.screens ?? {})).toEqual([]);
    expect(Object.keys(half?.panels ?? {})).toEqual([
      'topic-watches',
      'topic-checks',
      'rounds',
      // The Loop part of the rebuild loop sits beside the review rounds on the task page: five panels, not four.
      'loop',
      'ask-to-merged',
    ]);
    const Panel = half?.panels['topic-watches'] as AppComponent<PanelProps>;
    view = await mount(
      createElement(
        RouterProvider,
        null,
        createElement(Suspense, { fallback: null }, createElement(Panel as never, { subject: 'A7' } as never)),
      ),
    );
    await settleUntil(
      () => view?.container.querySelector('[data-empty="topic-watches"]') !== null,
      'the panel draws',
      interact,
    );
    expect(view.container.textContent).toContain('No watch is running on this topic.');
  });
});

class Catch extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p data-caught="">failed</p> : this.props.children;
  }
}

describe('a lazily loaded view', () => {
  it('throws a load that failed for the shell’s error boundary', async () => {
    const broken = lazyComponent<Record<string, never>>(async () => {
      throw new Error('no module');
    });
    view = await mount(
      <RouterProvider>
        <Catch>
          <Suspense fallback={<p data-loading="">…</p>}>{createElement(broken as never, {} as never)}</Suspense>
        </Catch>
      </RouterProvider>,
    );
    await settleUntil(
      () => view?.container.querySelector('[data-caught]') !== null,
      'the boundary caught it',
      interact,
    );
    expect(view.container.querySelector('[data-caught]')).not.toBeNull();
  });
});
