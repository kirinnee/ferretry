import { describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { interact, mount, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { ferret, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';

// The Overview opens only when the address names no other tab, and an earlier file of the same process may have left one: the page
// starts on the bare project address (set when it is drawn, when the DOM is there).
function At({ children }: { readonly children: ReactNode }) {
  useState(() => window.history.replaceState(null, '', `/d/workstation/projects/${PROJECT.id}`));
  return children;
}

const page = (hooks: Record<string, unknown>) => {
  const client = scripted({
    'GET /v1/projects': [PROJECT],
    'GET /v1/ferrets': [ferret('f1', PROJECT.path), ferret('f2', PROJECT.path)],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
  });
  return (
    <At>
      <WithAppHooks provided={hooks}>
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="workstation" projectId={PROJECT.id} />
        </RouterProvider>
      </WithAppHooks>
    </At>
  );
};

describe('a ferret on the Overview', () => {
  it('has its PR under its name when PRs & CI gives the line, and nothing for a ferret with no PR', async () => {
    const asked: string[] = [];
    const mounted = await mount(
      page({
        'projects.ferret-pr': {
          pr: async (id: string) => {
            asked.push(id);
            return id === 'f1' ? 'PR #9 · CI fails' : undefined;
          },
        },
      }),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-ferret-pr="f1"]') !== null,
      'the PR line',
      interact,
    );
    expect(mounted.container.querySelector('[data-overview-ferret-pr="f1"]')?.textContent).toBe('PR #9 · CI fails');
    expect(mounted.container.querySelector('[data-overview-ferret-pr="f2"]')).toBeNull();
    // asked once per set of ferrets, never in a circle
    expect(asked.toSorted()).toEqual(['f1', 'f2']);
    await mounted.unmount();
  });

  it('draws no PR line, and asks nothing, with no provider', async () => {
    const mounted = await mount(page({}));
    await settleUntil(() => (mounted.container.textContent ?? '').toLowerCase().includes('f1'), 'the ferret', interact);
    expect(mounted.container.querySelector('[data-overview-ferret-pr]')).toBeNull();
    // No open-PRs part drew anything: the left column is EMPTY (so it is hidden and the ferrets take its place), not a box with nothing in it.
    const left = mounted.container.querySelector('[data-overview-left]');
    expect(left).not.toBeNull();
    expect(left?.childNodes.length).toBe(0);
    await mounted.unmount();
  });

  it('reads the line again when the provider says PRs changed, so "checks running" does not stay when CI has failed since', async () => {
    let now = 'PR #9 · checks running';
    const listeners: Array<() => void> = [];
    const mounted = await mount(
      page({
        'projects.ferret-pr': {
          pr: async (id: string) => (id === 'f1' ? now : undefined),
          subscribe: (listener: () => void) => {
            listeners.push(listener);
            return () => undefined;
          },
        },
      }),
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-ferret-pr="f1"]')?.textContent === now,
      'the first line',
      interact,
    );
    now = 'PR #9 · CI fails';
    await interact(() => {
      for (const listener of listeners) listener();
    });
    await settleUntil(
      () => mounted.container.querySelector('[data-overview-ferret-pr="f1"]')?.textContent === 'PR #9 · CI fails',
      'the new line',
      interact,
    );
    await mounted.unmount();
  });
});
