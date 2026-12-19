/**
 * The browser entry for the re-run button shots over FAKE data (no daemon, no network): the real `CiRunPage` or `CiTab` for a
 * fixed fake run, on a client that answers the re-run the way the query says.
 *
 *   ?theme=<family>-<mode>
 *   &view=run|tab                 (default run)
 *   &answer=sent|refused|unknown  what the daemon says to the re-run (default sent)
 *   &run=failed|cancelled|check   which red run is drawn on the run page (the tab shows all three kinds at once)
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { CiRunPage } from '../../../../app/features/ci-run/ci-run-page.tsx';
import { CiTab } from '../../../../app/features/ci-run/ci-runs-list.tsx';
import type { CiClient } from '../../../../app/features/ci-run/ci-api.ts';
import type { CiRun } from '../../../../contract/wire.ts';
import { checkRun, failedRun, NOW, passingRun } from '../../../fixtures/ci-run-views.ts';
import { CANCELLED_RUN } from '../../../fixtures/flame-runs.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
for (const element of [document.documentElement, document.body]) {
  element.style.height = 'auto';
  element.style.overflow = 'visible';
}

const RERUN = 'POST /v1/pulls/:project/:repo/runs/:runId/rerun';
const answer = params.get('answer') ?? 'sent';
const which = params.get('run') ?? 'failed';
const red: CiRun =
  which === 'cancelled' ? CANCELLED_RUN : which === 'check' ? { ...checkRun(), status: 'failed' } : failedRun();
const all: readonly CiRun[] = [failedRun(), passingRun(), { ...checkRun(), id: 4242, status: 'failed' }];

const client: CiClient = {
  call: (async (route: string) => {
    if (route === RERUN) {
      if (answer === 'refused')
        throw Object.assign(new Error('This run is still going. Wait for it to end, then re-run it.'), {
          code: 'pulls_rerun_already_running',
        });
      return answer === 'unknown' ? { kind: 'unknown' } : { kind: 'sent', replayed: false };
    }
    return route.includes('/runs/:runId') ? red : all;
  }) as CiClient['call'],
};

const scope = { project: '11111111-1111-4111-8111-111111111111', repo: { owner: 'octo', name: 'hello' } };
const href = (_daemon: string, plugin: string, screen: string, p: Readonly<Record<string, string>> = {}) =>
  `/d/${plugin}/${screen}/${p.runId ?? ''}`;

const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
createRoot(root).render(
  <main data-scene-ready="" style={{ boxSizing: 'border-box', maxWidth: 960, margin: '0 auto', padding: 16 }}>
    <RouterProvider>
      {params.get('view') === 'tab' ? (
        <ScreenHrefProvider href={href}>
          <CiTab client={client} daemon="workstation" scope={scope} target={{ pr: 7 }} nowMs={NOW} />
        </ScreenHrefProvider>
      ) : (
        <CiRunPage client={client} scope={scope} runId={red.id} nowMs={NOW} />
      )}
    </RouterProvider>
  </main>,
);
