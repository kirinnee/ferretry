/** THROWAWAY (never in a PR branch): the CI tab over made-up data, for the pictures. ?mode=light|dark */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ProjectRuns } from '../../../../app/features/list/project-ci.tsx';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const html = document.documentElement;
html.dataset.style = 'paint';
html.dataset.palette = 'watercolour';
html.dataset.mode = mode;
html.dataset.theme = `watercolour-${mode}`;

const NOW = Date.parse('2026-12-26T20:00:00Z');
const P = '11111111-1111-4111-8111-111111111111';
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString().replace('.000Z', 'Z');
const sha = (c: string) => c.repeat(40);
const repo = (name: string) => ({ provider: 'github', owner: 'harbour', name });
const run = (id: number, name: string, branch: string, s: string, ci: string, startedAgo: number, tookMin: number, extra = {}) => ({
  id,
  name,
  title: `run ${id}`,
  branch,
  headSha: s,
  event: 'push',
  ci,
  startedAt: iso(startedAgo),
  updatedAt: iso(startedAgo - tookMin),
  by: 'anna',
  ...extra,
});
const pull = (repoName: string, number: number, title: string, s: string, ci: string, ref: string) => ({
  repo: repo(repoName),
  number,
  title,
  author: { login: 'anna' },
  state: 'open',
  draft: false,
  review: 'none',
  ci,
  headSha: s,
  headRef: ref,
  baseRef: 'main',
  createdAt: iso(600),
  updatedAt: iso(20),
  url: `https://github.com/harbour/${repoName}/pull/${number}`,
  mine: false,
  requestedMe: false,
  comments: 0,
});
const commit = (s: string, line: string, ago: number) => ({ sha: s, line, by: 'anna', at: iso(ago) });
const entry = (name: string, extra: object) => ({
  repo: repo(name),
  account: 'github-1',
  login: 'anna',
  checkedAt: iso(0),
  pulls: [],
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => !['runs', 'runsAt', 'main', 'release'].includes(k))),
});

const overview = {
  projects: [
    {
      project: P,
      watch: true,
      watchedBy: 'you',
      notify: { ciFailed: true, reviewRequested: true, changesRequested: true, approved: true, ciPassed: false, comment: false, closed: false },
      needsAccount: [],
      repos: [
        entry('ticket-shop', {
          pulls: [
            pull('ticket-shop', 41, 'Half price for dogs', sha('b'), 'failing', 'dogs'),
            pull('ticket-shop', 39, 'Print two tickets on one page', sha('c'), 'failing', 'twotix'),
          ],
          runs: [
            run(101, 'test', 'main', sha('a'), 'failing', 62, 9),
            run(102, 'lint', 'main', sha('a'), 'passing', 62, 2),
            run(111, 'test', 'dogs', sha('b'), 'failing', 22, 20),
            run(112, 'test', 'twotix', sha('c'), 'failing', 305, 5),
          ],
          runsAt: iso(0),
          main: { branch: 'main', commits: [commit(sha('a'), 'Round half tickets to the full cent', 61)], ci: 'failing', lookedAt: iso(0) },
        }),
        entry('harbour-map', {
          pulls: [pull('harbour-map', 7, 'Show the winter berths', sha('e'), 'running', 'berths')],
          runs: [
            run(201, 'build', 'main', sha('d'), 'running', 3, 0),
            run(211, 'build', 'berths', sha('e'), 'running', 3, 0),
          ],
          runsAt: iso(0),
          main: { branch: 'main', commits: [commit(sha('d'), 'Draw the north quay in the right place', 3)], ci: 'running', lookedAt: iso(0) },
        }),
        entry('timetable', {
          pulls: [pull('timetable', 118, 'Count the evening boats twice', sha('1'), 'passing', 'twice')],
          runs: [
            run(301, 'ci', 'main', sha('f'), 'passing', 14, 4),
            run(311, 'ci', 'twice', sha('1'), 'passing', 62, 4),
          ],
          runsAt: iso(0),
          main: { branch: 'main', commits: [commit(sha('f'), 'Read the evening boats from the new table', 12)], ci: 'passing', lookedAt: iso(0) },
        }),
      ],
    },
  ],
};

const client = {
  call: async (route: string) => (route === 'GET /v1/projects' ? [] : overview),
};

const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
const reactRoot = createRoot(root);
const navigate = (to: string): void => {
  if (new URL(to, window.location.href).pathname !== window.location.pathname) return;
  window.history.pushState(null, '', to);
  draw();
};
const draw = (): void =>
  reactRoot.render(
    <ScreenHrefProvider href={(_d, _p, screen, p = {}) => `/${screen}/${p.runId ?? p.number ?? ''}`}>
      <div data-scene-ready="" style={{ minHeight: '100%' }}>
        <main className="mx-auto w-full max-w-5xl p-panel">
          <ProjectRuns client={client as never} daemon="studio" nowMs={NOW} onNavigate={navigate} project={P} />
        </main>
      </div>
    </ScreenHrefProvider>,
  );
draw();
