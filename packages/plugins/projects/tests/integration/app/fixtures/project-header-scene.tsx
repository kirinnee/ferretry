/**
 * Browser entry for the project page header and the "needs you" strip: Projects' REAL detail page over a scripted daemon
 * with two scripted need sources. Fake names, no network. `?needs=none|both|asks|checks|failed` is what the sources report;
 * `?account=0` leaves the project with no linked account. `?theme=<palette>-<mode>`.
 */
import { WithAppHooks } from '@ferretry/app/testing/settings-shell';
import { RouterProvider } from '@ferretry/app/testing/router';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ProjectInfoSchema,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
  type ProjectNeedReading,
  type ProjectsNeedsSourceProps,
} from '../../../../contract/index.ts';
import { ProjectDetailPage } from '../../../../app/views/project-detail.tsx';
import { answerFor, FILES, summaryOf } from '../../../unit/app/support/finder-fixtures.ts';
import { PROJECT, scripted } from '../../../unit/app/support/client.ts';
import { projectPageRoutes } from './project-page-routes.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const needs = params.get('needs') ?? 'both';
const linked = params.get('account') !== '0';

const project = ProjectInfoSchema.parse({
  ...PROJECT,
  accounts: linked ? ['github-adelphi'] : [],
  repos: [
    { path: 'site', remote: 'https://github.com/fake-org/site', provider: 'github' },
    { path: 'docs', remote: 'https://github.com/fake-org/docs', provider: 'github' },
  ],
  lastActivity: new Date(Date.now() - 3 * 3_600_000).toISOString(),
});

const source = (reading: ProjectNeedReading) => ({
  source: function Source({ report }: ProjectsNeedsSourceProps) {
    useEffect(() => {
      report(reading);
    }, [report]);
    return null;
  },
});
const ready = (count: number, to: string): ProjectNeedReading => ({ state: 'ready', need: { count, to } });
const asks = needs === 'both' || needs === 'asks' || needs === 'failed' ? ready(2, '/board') : ready(0, '/board');
// `failed`: the PRs read failed (no count known), beside a real count of asks.
const checks: ProjectNeedReading =
  needs === 'failed'
    ? { state: 'failed' }
    : needs === 'both' || needs === 'checks'
      ? ready(1, '/pulls')
      : ready(0, '/pulls');

const client = scripted({
  ...projectPageRoutes(project),
  'GET /v1/projects': () => [project],
  'GET /v1/ferrets': [],
  // The folder is there: Start waits for it to be confirmed.
  'GET /v1/projects/:id/folder': { present: true },
  [FILES]: (call: { query?: Readonly<Record<string, string>> }) =>
    answerFor(summaryOf(), call.query?.q, Number(call.query?.limit ?? 50)),
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" style={{ height: '100dvh' }}>
      <WithAppHooks
        provided={{ [PROJECTS_NEEDS_ASKS_HOOK]: source(asks), [PROJECTS_NEEDS_CHECKS_HOOK]: source(checks) }}
      >
        <RouterProvider>
          <ProjectDetailPage client={client} daemon="fake" projectId={project.id} />
        </RouterProvider>
      </WithAppHooks>
    </div>,
  );
