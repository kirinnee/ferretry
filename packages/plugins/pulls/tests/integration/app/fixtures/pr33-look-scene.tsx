/** THROWAWAY (never merged): the PR list and the Overview parts when GitHub refuses a repository. Fake names only. */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import type { PullsClient } from '../../../../app/lib/client.ts';
import { ProjectPulls } from '../../../../app/features/list/project-section.tsx';
import { OverviewOpenPulls, OverviewRepositories } from '../../../../app/features/overview/overview-parts.tsx';
import { WatchOverviewSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kind = params.get('case') ?? 'all';
const part = params.get('part') ?? 'list';
const NOW = Date.parse('2026-02-03T12:00:00Z');
const A = '11111111-1111-4111-8111-111111111111';
const DEMO = { provider: 'github', owner: 'octo-fake', name: 'garden' } as const;
const VAULT = { provider: 'github', owner: 'acme-fake', name: 'vault' } as const;
const TOWER = { provider: 'github', owner: 'north-fake', name: 'tower' } as const;
const NOTIFY = { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false };
const pull = (number: number, repo: typeof DEMO, over: Record<string, unknown> = {}) => ({
  repo, number, title: `Change number ${number}`, author: { login: 'alice-fake' }, state: 'open', draft: false, review: 'none',
  ci: 'passing', headSha: 'a'.repeat(40), headRef: `branch-${number}`, baseRef: 'main', createdAt: '2026-02-01T10:00:00Z',
  updatedAt: '2026-02-03T11:56:00Z', url: `https://github.com/x/y/pull/${number}`, mine: false, requestedMe: false, comments: 0, ...over,
});
const read = (repo: typeof DEMO, pulls: unknown[], over: Record<string, unknown> = {}) => ({
  repo, account: 'github-1', login: 'me-fake', checkedAt: '2026-02-03T11:59:00Z', pulls, ...over,
});
const view = (over: Record<string, unknown>) => ({ project: A, watch: true, watchedBy: 'you', notify: NOTIFY, repos: [], needsAccount: [], ...over });
const cases: Record<string, unknown> = {
  all: view({ unreadable: [{ repo: VAULT, code: 'pulls_denied' }, { repo: TOWER, code: 'pulls_org_blocked' }] }),
  signedout: view({ unreadable: [{ repo: VAULT, code: 'pulls_signed_out' }] }),
  beside: view({ repos: [read(DEMO, [])], unreadable: [{ repo: TOWER, code: 'pulls_org_blocked' }] }),
  before: view({ repos: [read(DEMO, [pull(7, DEMO, { title: 'Water the roses' })]), read(VAULT, [pull(9, VAULT, { title: 'Rotate the keys' })], { problem: 'pulls_denied' })] }),
};
const client: PullsClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/watch') return WatchOverviewSchema.parse({ projects: [cases[kind]] });
    if (route === 'GET /v1/projects') return [{ id: A, name: 'garden-fake', repos: [{}] }];
    return { view: {} };
  }) as PullsClient['call'],
};
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <ScreenHrefProvider href={(_d, plugin, _s, p = {}) => (plugin === 'projects' ? `/projects/${p.id ?? ''}` : `/pulls/${p.repo ?? ''}/${p.number ?? ''}`)}>
    <div data-scene-ready="" style={{ height: '100%' }}>
      <main className="mx-auto grid w-full max-w-3xl gap-sm p-panel">
        {part === 'list' ? (
          <section className="kt-panel grid gap-sm p-panel">
            <ProjectPulls client={client} daemon="workstation" nowMs={NOW} onNavigate={() => undefined} project={A} />
          </section>
        ) : (
          [OverviewRepositories, OverviewOpenPulls].map(Part => (
            <Part client={client} daemon="workstation" key={Part.name} layout="wide" nowMs={NOW} onNavigate={() => undefined} project={A} />
          ))
        )}
      </main>
    </div>
  </ScreenHrefProvider>,
);
