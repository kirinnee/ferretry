import { useRouter } from '@ferretry/app';
import type { AppComponent, ScreenProps } from '@ferretry/kernel/manifest';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { runPlaceOf } from '../../lib/thing.ts';
import { PageBar } from '../pr-page/way-back.tsx';
import { CiRunPage } from './ci-run-page.tsx';

/** The `ci-run` screen: `/pulls/:project/:repo/runs/:runId`, one workflow run's jobs, steps and timing. */
export const createCiRunScreen = (client: PullsClient): AppComponent<ScreenProps> =>
  function CiRunScreen({ params }) {
    const { route, navigate } = useRouter();
    const repo = parseRepoSegment(params.repo ?? '');
    const runId = /^[0-9]{1,15}$/u.test(params.runId ?? '') ? Number(params.runId) : undefined;
    if (
      route.kind !== 'screen' ||
      route.daemon === undefined ||
      params.project === undefined ||
      repo === undefined ||
      runId === undefined
    )
      return (
        <p className="kt-panel m-panel p-panel" role="status">
          This address does not name a CI run.
        </p>
      );
    return (
      <div className="h-full min-h-0 overflow-y-auto p-panel pt-0">
        <PageBar daemon={route.daemon} onNavigate={navigate} project={params.project} />
        <CiRunPage
          client={client}
          daemon={route.daemon}
          key={`${params.project}/${params.repo}/${params.runId}`}
          runId={runId}
          scope={{ project: params.project, repo }}
          {...runPlaceOf(globalThis.location?.search ?? '')}
        />
      </div>
    );
  };
