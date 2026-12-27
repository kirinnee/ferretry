import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount, RouterProvider, settleUntil, WithAppHooks } from '@ferretry/app/testing';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { ferret, PROJECT, SWITCH_OFF, scripted } from './support/client.ts';

// The Overview opens only when the address names no other tab, and an earlier file of the same process may have left one: start on the bare project address.
beforeEach(() => {
  window.history.replaceState(null, '', `/d/workstation/projects/${PROJECT.id}`);
});

const page = (hooks: Record<string, unknown>) => {
  const client = scripted({
    'GET /v1/projects': [PROJECT],
    'GET /v1/ferrets': [ferret('f1', PROJECT.path), ferret('f2', PROJECT.path)],
    'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
  });
  return (
    <WithAppHooks provided={hooks}>
      <RouterProvider>
        <ProjectDetailPage client={client} daemon="workstation" projectId={PROJECT.id} />
      </RouterProvider>
    </WithAppHooks>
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
    await settleUntil(() => (mounted.container.textContent ?? '').includes('f1'), 'the ferret', interact);
    expect(mounted.container.querySelector('[data-overview-ferret-pr]')).toBeNull();
    await mounted.unmount();
  });
});
