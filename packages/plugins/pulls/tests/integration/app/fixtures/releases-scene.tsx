/**
 * The browser entry for the Releases section: the REAL `ReleasesSection` over a scripted client and FAKE data (no real
 * repository, login or account), on a fixed clock. `?case=states|long`. `?theme=<family>-<mode>`.
 *
 * `states` shows every state side by side: a release with merged PRs waiting, nothing new, no release yet, a repository
 * that could not be read, a release whose count could not be read, and a check that is more than five minutes old.
 * `long` is the stress: one unbroken 100-character title and tag, a bidi override, and a capped wait.
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import type { ReleasesClient } from '../../../../app/features/releases/api.ts';
import { ReleasesSection } from '../../../../app/features/releases/releases-section.tsx';
import { ReleasesAnswerSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kind = params.get('case') ?? 'states';

const NOW = Date.parse('2026-02-03T12:00:00Z');
const PROJECT = '11111111-1111-4111-8111-111111111111';
const repo = (name: string) => ({ provider: 'github', owner: 'octo-fake', name }) as const;
const url = (name: string, tag: string) => `https://github.com/octo-fake/${name}/releases/tag/${tag}`;
const latest = (name: string, tag: string, title: string, publishedAt: string) => ({
  tag,
  name: title,
  publishedAt,
  url: url(name, tag),
});

const states = [
  {
    state: 'read',
    repo: repo('ferretry-demo'),
    latest: latest('ferretry-demo', 'v1.4.0', 'Faster exports', '2026-01-31T12:00:00Z'),
    ready: {
      branch: 'main',
      commits: 7,
      pulls: [
        { number: 44, title: 'Docs pass' },
        { number: 42, title: 'Add the export button' },
        { number: 41, title: 'Fix the flaky retry in the handoff' },
      ],
      morePulls: 0,
      capped: false,
    },
    checkedAt: '2026-02-03T11:59:20Z',
  },
  {
    state: 'read',
    repo: repo('quiet-repo'),
    latest: latest('quiet-repo', 'v0.9.1', 'Patch', '2025-12-01T09:00:00Z'),
    ready: { branch: 'main', commits: 0, pulls: [], morePulls: 0, capped: false },
    checkedAt: '2026-02-03T11:58:00Z',
  },
  { state: 'read', repo: repo('brand-new'), checkedAt: '2026-02-03T11:59:50Z' },
  { state: 'unread', repo: repo('no-account-repo'), code: 'pulls_no_account' },
  {
    state: 'read',
    repo: repo('count-missing'),
    latest: latest('count-missing', 'v2.0.0', 'Big one', '2026-02-02T08:00:00Z'),
    readyCode: 'pulls_paused',
    checkedAt: '2026-02-03T11:59:00Z',
  },
  {
    state: 'read',
    repo: repo('stale-check'),
    latest: latest('stale-check', 'v3.1.0', 'Older check', '2026-01-20T08:00:00Z'),
    ready: {
      branch: 'develop',
      commits: 1,
      pulls: [{ number: 9, title: 'One small thing' }],
      morePulls: 0,
      capped: false,
    },
    checkedAt: '2026-02-03T11:48:00Z',
  },
];

const longTag = `v${'1'.repeat(98)}`;
const long = [
  {
    state: 'read',
    repo: repo('a-repository-with-a-really-quite-long-name-that-keeps-going-and-going'),
    latest: latest('long', longTag, `${'unbroken'.repeat(12)} and then some words that wrap`, '2026-02-03T11:00:00Z'),
    ready: {
      branch: 'a-default-branch-with-a-very-long-name-indeed',
      commits: 612,
      pulls: [
        { number: 1001, title: `A very long title ${'unbroken'.repeat(14)} and then some words that wrap` },
        { number: 1002, title: '‮evil right-to-left override title' },
        ...Array.from({ length: 28 }, (_, at) => ({ number: 900 - at, title: `Routine change ${at + 1}` })),
      ],
      morePulls: 12,
      capped: true,
    },
    checkedAt: '2026-02-03T11:59:20Z',
  },
];

const client: ReleasesClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/:project/releases')
      return ReleasesAnswerSchema.parse({ project: PROJECT, repos: kind === 'long' ? long : states });
    throw new Error(`unexpected ${route}`);
  }) as ReleasesClient['call'],
};

const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
createRoot(root).render(
  <ScreenHrefProvider href={(_daemon, _plugin, _screen, p = {}) => `/pulls/${p.repo ?? ''}/${p.number ?? ''}`}>
    <div data-scene-ready="" style={{ height: '100%' }}>
      <main className="mx-auto w-full max-w-3xl p-panel" data-scene-releases="">
        <ReleasesSection client={client} daemon="workstation" nowMs={NOW} onOpen={() => undefined} project={PROJECT} />
      </main>
    </div>
  </ScreenHrefProvider>,
);
