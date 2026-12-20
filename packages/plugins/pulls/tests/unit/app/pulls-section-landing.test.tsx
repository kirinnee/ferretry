import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { ScreenHrefProvider } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { IssuesClient } from '../../../app/features/issues/api.ts';
import { IssuesSection } from '../../../app/features/issues/issues-section.tsx';
import type { ReleasesClient } from '../../../app/features/releases/api.ts';
import { ReleasesSection } from '../../../app/features/releases/releases-section.tsx';

/** More's Releases and Issues links land on their own section of the PRs tab (`?section=`), once, when it first draws. */
const PROJECT = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-02-03T12:00:00Z');
const REPO = { provider: 'github', owner: 'octo-fake', name: 'demo' } as const;

const releases = {
  project: PROJECT,
  repos: [
    {
      state: 'read',
      repo: REPO,
      latest: {
        tag: 'v1',
        name: 'One',
        publishedAt: '2026-01-31T12:00:00Z',
        url: 'https://github.com/o/d/releases/v1',
      },
      checkedAt: '2026-02-03T11:59:20Z',
    },
  ],
};
const issues = {
  project: PROJECT,
  repos: [{ state: 'read', repo: REPO, issues: [], more: false, checkedAt: '2026-02-03T11:59:20Z' }],
};

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

// The DOM registers lazily (on the first mount), and this stub needs its Element first.
ensureDom();
const scrolled: string[] = [];
// Restored after the file: every unit file shares one process, so a stub left on Element.prototype leaks.
const ownScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
afterAll(() => {
  if (ownScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', ownScrollIntoView);
  else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});
Object.defineProperty(Element.prototype, 'scrollIntoView', {
  configurable: true,
  value(this: Element) {
    scrolled.push(this.getAttribute('aria-label') ?? '');
  },
});

let open: Mounted | undefined;
afterEach(async () => {
  scrolled.length = 0;
  await open?.unmount();
  open = undefined;
});

const both = (search: string) => (
  <At url={`/d/box/projects/${PROJECT}?tab=prs${search}`}>
    <RouterProvider>
      <ScreenHrefProvider href={() => undefined}>
        <ReleasesSection
          client={{ call: (async () => releases) as unknown as ReleasesClient['call'] }}
          daemon="box"
          nowMs={NOW}
          onOpen={() => undefined}
          project={PROJECT}
        />
        <IssuesSection
          client={{ call: (async () => issues) as unknown as IssuesClient['call'] }}
          daemon="box"
          nowMs={NOW}
          onOpen={() => undefined}
          project={PROJECT}
        />
      </ScreenHrefProvider>
    </RouterProvider>
  </At>
);

const drawn = async (mounted: Mounted): Promise<void> =>
  await settleUntil(
    () =>
      mounted.container.querySelector('[data-releases]') !== null &&
      mounted.container.querySelector('[data-issues]') !== null,
    'both sections',
    interact,
  );

describe('the PRs tab sections', () => {
  it('lands on Releases for ?section=releases, and on Issues for ?section=issues, once each', async () => {
    open = await mount(both('&section=releases'));
    await drawn(open);
    expect(scrolled).toEqual(['Releases']);
    await open.unmount();
    scrolled.length = 0;
    open = await mount(both('&section=issues'));
    await drawn(open);
    expect(scrolled).toEqual(['Issues']);
  });

  it('scrolls nothing when the address names no section', async () => {
    open = await mount(both(''));
    await drawn(open);
    expect(scrolled).toEqual([]);
  });
});
