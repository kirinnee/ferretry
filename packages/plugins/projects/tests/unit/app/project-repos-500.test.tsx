import { describe, expect, it } from 'bun:test';
import { interact, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { ProjectDetailPage } from '../../../app/views/project-detail.tsx';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { AtTab } from './support/at-tab.tsx';
import { PROJECT, SWITCH_OFF, scripted } from './support/client.ts';
import { answerFor, FILES, summaryOf } from './support/finder-fixtures.ts';

/** The Repositories card of a project that holds 500 repositories (made-up names): every one is drawn, and the time is printed (PAGE500 ...). */
const REPOS = 500;
const big = ProjectInfoSchema.parse({
  ...PROJECT,
  repos: Array.from({ length: REPOS }, (_, n) => ({
    path: `g${Math.floor(n / 20)}/r${n}`,
    remote: `https://github.com/octo/r${n}`,
    provider: 'github',
  })),
});

describe('the project page with 500 repositories', () => {
  it('draws the Repositories card with every repository, and says how long it took', async () => {
    const client = scripted({
      'GET /v1/projects': () => [big],
      'GET /v1/ferrets': [],
      'GET /v1/board/projects/:projectId/switch': SWITCH_OFF,
      [FILES]: (call: { query?: Record<string, string> }) =>
        answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
    });
    const started = performance.now();
    const mounted = await mount(
      <AtTab project={PROJECT.id} tab="settings&card=repositories">
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="workstation" projectId={PROJECT.id} />
        </RouterProvider>
      </AtTab>,
    );
    await settleUntil(
      () => mounted.container.querySelectorAll('[data-project-repo]').length === REPOS,
      'all 500 repositories',
      interact,
    );
    const ms = Math.round(performance.now() - started);
    const nodes = mounted.container.querySelectorAll('*').length;
    console.info(`PAGE500 rows=${REPOS} dom_nodes=${nodes} render_ms=${ms}`);
    expect(mounted.container.querySelectorAll('[data-project-repo]')).toHaveLength(REPOS);
    await mounted.unmount();
  }, 60_000);
});
