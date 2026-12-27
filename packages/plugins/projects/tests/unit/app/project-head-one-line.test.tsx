/**
 * THE PROJECT'S HEAD ON ONE LINE (the four pages, part B): the way back, the name, the tabs, Start and the three dots stand on one line,
 * the tab list keeps its roles and ids, and the panel stands under the head.
 */
import { describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { interact, mount, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { PROJECT, SWITCH_OFF, scripted } from './support/client.ts';

const client = (): ProjectsClient =>
  scripted({
    'GET /v1/projects': [PROJECT],
    'GET /v1/ferrets': [],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
  });

function At({ url, children }: { readonly url: string; readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', url));
  return children;
}

describe('the head of a project page', () => {
  it('holds the back arrow, the name, the tabs, Start and the dots on one line, with the panel under it', async () => {
    const one = client();
    const mounted = await mount(
      <At url={`/d/workstation/projects/${PROJECT.id}?tab=files`}>
        <WithAppHooks provided={{}}>
          <RouterProvider>
            <ProjectDetailPage client={one} daemon="workstation" projectId={PROJECT.id} />
          </RouterProvider>
        </WithAppHooks>
      </At>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-project-head]') !== null, 'the head', interact);
    const head = mounted.container.querySelector('[data-project-head]');
    expect(head?.querySelector('[aria-label="Back to Projects"]')).not.toBeNull();
    const list = head?.querySelector('[role="tablist"]');
    expect(list).not.toBeNull();
    expect(head?.querySelector('[data-project-start]')).not.toBeNull();
    expect(head?.querySelector('[data-project-more]')).not.toBeNull();
    // No line under the head or under the tabs.
    expect(head?.className ?? '').not.toContain('border-b');
    expect(list?.className ?? '').not.toContain('border-b');
    // The roles and ids still match.
    const tab = list?.querySelector('[role="tab"][aria-selected="true"]');
    const panel = mounted.container.querySelector('[role="tabpanel"]');
    expect(tab?.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.getAttribute('aria-labelledby')).toBe(tab?.id);
    expect(head?.contains(panel ?? null)).toBe(false);
    await mounted.unmount();
  });
});
