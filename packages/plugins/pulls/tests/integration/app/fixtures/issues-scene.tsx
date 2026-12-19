/**
 * The browser entry for the Issues section and the issue page: the REAL components over a scripted client and FAKE data (no
 * real repository, login or account), on a fixed clock. `?case=states|long|page|made`. `?theme=<family>-<mode>`.
 *
 * `states` shows every list state side by side: a repository with issues (labels, comments, a card already made), one with
 * none, one that could not be read, an old check, and a list that holds more than were read. `long` is the stress: unbroken
 * 100-character words, a bidi override, 30 issues folded to five. `page` is one issue with its description, comments and the
 * "Make a task" button; `made` is the same after the card exists.
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import type { IssuesClient } from '../../../../app/features/issues/api.ts';
import { IssuePageView } from '../../../../app/features/issues/issue-page.tsx';
import { IssuesSection } from '../../../../app/features/issues/issues-section.tsx';
import { IssuePageAnswerSchema, IssuesAnswerSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kind = params.get('case') ?? 'states';

const NOW = Date.parse('2026-02-03T12:00:00Z');
const PROJECT = '11111111-1111-4111-8111-111111111111';
const repo = (name: string) => ({ provider: 'github', owner: 'octo-fake', name }) as const;
const issue = (name: string, number: number, over: Record<string, unknown> = {}) => ({
  repo: repo(name),
  number,
  title: `Issue number ${number}`,
  author: { login: 'someone' },
  labels: [],
  assignees: [],
  comments: 0,
  createdAt: '2026-02-01T12:00:00Z',
  updatedAt: '2026-02-03T09:00:00Z',
  url: `https://github.com/octo-fake/${name}/issues/${number}`,
  ...over,
});

const states = [
  {
    state: 'read',
    repo: repo('ferretry-demo'),
    issues: [
      issue('ferretry-demo', 44, {
        title: 'The export button does nothing on phones',
        labels: [{ name: 'bug' }, { name: 'help wanted' }],
        comments: 4,
        author: { login: 'amy-fake' },
      }),
      issue('ferretry-demo', 41, {
        title: 'Add a dark mode for the board',
        labels: [{ name: 'enhancement' }],
        updatedAt: '2026-01-28T09:00:00Z',
        card: 'F312',
      }),
      issue('ferretry-demo', 12, { title: 'Docs: explain the handoff', updatedAt: '2025-12-20T09:00:00Z' }),
    ],
    more: false,
    checkedAt: '2026-02-03T11:59:20Z',
  },
  { state: 'read', repo: repo('quiet-repo'), issues: [], more: false, checkedAt: '2026-02-03T11:58:00Z' },
  { state: 'unread', repo: repo('no-account-repo'), code: 'pulls_no_account' },
  {
    state: 'read',
    repo: repo('stale-check'),
    issues: [issue('stale-check', 9, { title: 'One small thing' })],
    more: true,
    checkedAt: '2026-02-03T11:48:00Z',
  },
];

const longWord = 'unbroken'.repeat(12);
const long = [
  {
    state: 'read',
    repo: repo('a-repository-with-a-really-quite-long-name-that-keeps-going-and-going'),
    issues: [
      issue('long', 1001, {
        title: `A very long title ${longWord} and then some words that wrap`,
        labels: [{ name: longWord }, { name: 'second label' }, { name: 'third' }, { name: 'fourth label here' }],
        author: { login: 'a-login-that-is-quite-long-indeed-for-github' },
        comments: 1234,
        card: 'F99999',
      }),
      issue('long', 1002, { title: '‮evil right-to-left override title' }),
      ...Array.from({ length: 28 }, (_, at) => issue('long', 900 - at, { title: `Routine issue ${at + 1}` })),
    ],
    more: true,
    checkedAt: '2026-02-03T11:59:20Z',
  },
];

const comment = (id: number, login: string, body: string) => ({
  id: String(id),
  author: { login },
  body,
  createdAt: '2026-02-02T10:00:00Z',
  url: 'https://github.com/octo-fake/ferretry-demo/issues/44',
});

const pageFor = (card?: string) => ({
  kind: 'page',
  issue: {
    ...issue('ferretry-demo', 44, {
      title: 'The export button does nothing on phones',
      labels: [{ name: 'bug' }, { name: 'help wanted' }],
      assignees: ['amy-fake', 'bo-fake'],
      comments: 3,
      author: { login: 'amy-fake' },
      ...(card === undefined ? {} : { card }),
    }),
    body: `Tapping **Export** on a phone does nothing.\n\nSteps:\n\n1. Open a project\n2. Tap Export\n3. Nothing happens\n\n> It works on desktop.\n\n\`\`\`\nTypeError: undefined is not a function\n\`\`\`\n\nSee https://github.com/octo-fake/ferretry-demo/pull/40 for the change that may have caused it. ${longWord}`,
  },
  comments: [
    comment(1, 'helper-fake', 'I can reproduce this on an iPhone.'),
    comment(2, 'amy-fake', 'Taking a look.\n\n- the handler is not bound\n- the test did not run on touch'),
    comment(3, 'bo-fake', '<script>alert(1)</script> ![shot](https://evil.example/x.png)'),
  ],
  truncated: false,
});

let made = kind === 'made';
const client: IssuesClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/pulls/:project/issues')
      return IssuesAnswerSchema.parse({ project: PROJECT, repos: kind === 'long' ? long : states });
    if (route === 'GET /v1/pulls/:project/:repo/issues/:number')
      return IssuePageAnswerSchema.parse(pageFor(made ? 'F412' : undefined));
    if (route === 'POST /v1/pulls/:project/:repo/issues/:number/task') {
      made = true;
      return { kind: 'card', id: 'F412', existing: false, replayed: false, holder: 'lead-fake' };
    }
    throw new Error(`unexpected ${route}`);
  }) as IssuesClient['call'],
};

const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
const page = kind === 'page' || kind === 'made';
createRoot(root).render(
  <ScreenHrefProvider
    href={(_daemon, plugin, screen, p = {}) => `/${plugin}/${screen}/${p.repo ?? p.id ?? ''}/${p.number ?? ''}`}
  >
    <div data-scene-ready="" style={{ height: '100%' }}>
      {page ? (
        <IssuePageView
          address={{ project: PROJECT, owner: 'octo-fake', name: 'ferretry-demo', number: 44 }}
          client={client}
          daemon="workstation"
          onNavigate={() => undefined}
        />
      ) : (
        <main className="mx-auto w-full max-w-3xl p-panel" data-scene-issues="">
          <IssuesSection client={client} daemon="workstation" nowMs={NOW} onOpen={() => undefined} project={PROJECT} />
        </main>
      )}
    </div>
  </ScreenHrefProvider>,
);
