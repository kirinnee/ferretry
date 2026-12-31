/**
 * The D7 machine (`d7-daemon.ts`) with a project on GitHub: one ferret's chat, item, topic and task whose words link to a pull request, a
 * comment of it, a comment on a line, a CI job, an issue, and a repository that is NOT the project's. Made-up words and people only.
 */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
import { GARDEN_BOOK } from './garden-book.ts';
import { answerFor as base, CONVERSATION_ROWS as BASE_ROWS } from './d7-daemon.ts';

const PROJECT = '9f3c2a54-7b1e-4d6a-9c11-2f8e77d3b901';
const REPO = { provider: 'github', owner: 'octo-fake', name: 'garden' } as const;
const HOME = 'https://github.com/octo-fake/garden';
const T0 = Date.UTC(2026, 11, 26, 17, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

export const LINKS = {
  pull: `${HOME}/pull/42`,
  comment: `${HOME}/pull/42#issuecomment-18`,
  line: `${HOME}/pull/42#discussion_r7`,
  job: `${HOME}/actions/runs/1002/job/5`,
  issue: `${HOME}/issues/12`,
  elsewhere: 'https://github.com/someone-fake/other/pull/3',
} as const;

const WORDS = [
  `The hose timer is ready to read: ${LINKS.pull}`,
  '',
  `- a question for you [in the talk](${LINKS.comment})`,
  `- one more [on a line](${LINKS.line})`,
  `- the [failed job](${LINKS.job}) is a slow pump test`,
  `- it closes [the leaking hose](${LINKS.issue})`,
  `- the pump library has [its own change](${LINKS.elsewhere})`,
].join('\n');

export const GITHUB_ROWS = [
  ...BASE_ROWS,
  { id: 'gh:1', version: { epoch: 1, seq: 95 }, kind: 'assistant-text', text: WORDS, at: at(60) },
];

const TALK = [
  'Can the timer keep yesterday’s plan when the pump is off?',
  'It does: the plan is read once a day.',
  'And after a power cut?',
  'Then it waits for the next full hour.',
];
const PULL_PAGE = {
  kind: 'page',
  pull: {
    repo: REPO,
    number: 42,
    title: 'Water the beds by a timer',
    author: { login: 'alice-fake' },
    state: 'open',
    draft: false,
    review: 'changes_requested',
    ci: 'failing',
    headSha: 'b'.repeat(40),
    headRef: 'feature/timer',
    baseRef: 'main',
    createdAt: at(-900),
    updatedAt: at(30),
    url: LINKS.pull,
    body: [
      '## What this does',
      '',
      'Waters each bed at its own hour.',
      '',
      '- a plan for each bed',
      '- a stop when it rains',
      '',
      `Closes ${LINKS.issue}. The failed run is [this one](${LINKS.job}).`,
      '',
      '| Bed | Hour | Litres |',
      '| --- | ---: | ---: |',
      '| Roses | 6:00 | 12 |',
      '| Beans | 7:30 | 9 |',
      '',
      '```ts',
      'const next = beds.find(bed => bed.hour > now) ?? beds[0];',
      '```',
      '',
      'Read [the pump’s book](https://example.com/pump-book), and ask :zoe or see &F12.',
      '',
      '![the plan of the beds](https://example.com/beds.png)',
    ].join('\n'),
    requestedReviewers: ['bob-fake'],
    commits: 3,
    changedFiles: 1,
    additions: 260,
    deletions: 0,
  },
  comments: Array.from({ length: 18 }, (_, index) => ({
    id: String(index + 1),
    author: { login: index % 2 === 0 ? 'bob-fake' : 'alice-fake' },
    body: TALK[index % TALK.length],
    createdAt: at(-800 + index * 20),
    url: `${LINKS.pull}#issuecomment-${String(index + 1)}`,
  })),
  reviews: [],
  checks: {
    state: 'failing',
    total: 2,
    passed: 1,
    failed: 1,
    running: 0,
    queued: 0,
    items: [
      { name: 'lint', status: 'passed', url: `${HOME}/actions/runs/1002/job/4` },
      { name: 'pump tests', status: 'failed', url: LINKS.job },
    ],
  },
  truncated: false,
  fromCache: false,
};
const FILES = {
  files: [
    {
      path: 'src/timer.ts',
      status: 'added',
      additions: 260,
      deletions: 0,
      patch: [
        '@@ -0,0 +1,260 @@',
        ...Array.from({ length: 260 }, (_, index) => `+const bed${String(index + 1)} = ${String(index % 24)};`),
      ].join('\n'),
    },
    {
      path: 'docs/beds.md',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1,1 +1,1 @@\n-# The old beds\n+# The beds and their hours',
    },
    {
      path: GARDEN_BOOK.path,
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1,1 +1,1 @@\n-# The garden book\n+# The garden book, with the timer',
    },
  ],
  truncated: false,
  unreadable: 0,
  fromCache: false,
};
const THREADS = {
  threads: [
    {
      id: 'T7',
      resolved: false,
      outdated: false,
      path: 'src/timer.ts',
      line: 210,
      side: 'right',
      comments: [
        {
          id: '7',
          author: { login: 'bob-fake' },
          body: 'Is this bed in the shade?',
          createdAt: at(-60),
          url: LINKS.line,
        },
      ],
    },
  ],
  truncated: false,
  fetchedAt: at(30),
};
const step = (number: number, name: string, from: number, to: number, status = 'passed') => ({
  number,
  name,
  status,
  start: at(from),
  end: at(to),
});
const RUN = {
  id: 1002,
  name: 'Garden checks',
  attempt: 1,
  headSha: 'b'.repeat(40),
  trigger: 'pull_request',
  status: 'failed',
  createdAt: at(0),
  start: at(1),
  end: at(9),
  queuedMs: 60_000,
  wallMs: 480_000,
  url: `${HOME}/actions/runs/1002`,
  jobs: [
    {
      id: 4,
      name: 'lint',
      status: 'passed',
      start: at(1),
      end: at(2),
      queuedMs: 60_000,
      url: `${HOME}/actions/runs/1002/job/4`,
      steps: [step(1, 'Lint', 1, 2)],
    },
    {
      id: 5,
      name: 'pump tests',
      status: 'failed',
      start: at(1),
      end: at(9),
      queuedMs: 60_000,
      url: LINKS.job,
      steps: [
        step(1, 'Install', 1, 3),
        step(2, 'Run the pump', 3, 9, 'failed'),
        { number: 3, name: 'Water the far beds', status: 'skipped' },
        step(4, 'Post Install', 9, 9),
        step(5, 'Complete job', 9, 9),
      ],
    },
  ],
};
/** A long log: the pump gives up in its last lines. */
const LOG = {
  jobId: 5,
  steps: [
    { number: 1, name: 'Install', status: 'passed', failed: false, text: 'Reading the parts list\nAll parts are here' },
    {
      number: 2,
      name: 'Run the pump',
      status: 'failed',
      failed: true,
      text: [
        ...Array.from(
          { length: 400 },
          (_, index) => `bed ${String((index % 24) + 1)}: watered, ${String(index + 3)} litres`,
        ),
        'bed 9: no water after 30 seconds',
        '##[error]The pump test ended with exit code 1.',
      ].join('\n'),
    },
    {
      number: 4,
      numbers: [4, 5],
      name: 'Post Install + Complete job',
      failed: false,
      text: 'Putting the tools away\nCleaning up',
    },
  ],
  truncated: false,
  endMissing: false,
  totalBytes: 14_000,
};
const ISSUE_PAGE = {
  kind: 'page',
  issue: {
    repo: REPO,
    number: 12,
    title: 'The hose leaks at the second bed',
    author: { login: 'carol-fake' },
    labels: [{ name: 'bug' }],
    assignees: [],
    comments: 1,
    createdAt: at(-2000),
    updatedAt: at(-900),
    url: LINKS.issue,
    state: 'open',
    body: 'A small pool each morning.\n\n1. open the tap\n2. wait a minute\n3. look at the second bed',
  },
  comments: [
    {
      id: '9',
      author: { login: 'alice-fake' },
      body: 'The timer will stop it.',
      createdAt: at(-900),
      url: `${LINKS.issue}#issuecomment-9`,
    },
  ],
  truncated: false,
};

/** A page of the repository, before and after: a table, code, and what a file may hold that must stay words. */
const BEDS = [
  '# The beds and their hours',
  '',
  '| Bed | Hour |',
  '| --- | ---: |',
  '| Roses | 6:00 |',
  '',
  'Ask :zoe or see &F12, read [the pump’s book](https://example.com/pump-book) and [the next page](../next.md).',
  '',
  '![the plan of the beds](https://example.com/beds.png)',
  '',
  '<!-- the hours are of summer -->',
  '',
  '```fy-render html',
  '<p>drawn</p><script>document.title = "ran"</script>',
  '```',
].join('\n');

/** The same page BEFORE the pull request: an older heading, and a link that led to another address behind the same words (a change a picture cannot show). */
const BEDS_BEFORE = BEDS.replace('# The beds and their hours', '# The old beds').replace(
  'https://example.com/pump-book',
  'https://example.com/old-pump-book',
);

const REPO_AT = `/v1/pulls/${PROJECT}/octo-fake~garden`;
const ANSWERS: Readonly<Record<string, unknown>> = {
  '/v1/pulls/for-ferret/zoe/project': {
    outcome: 'project',
    project: PROJECT,
    name: 'garden',
    watch: true,
    repos: [{ repo: REPO, ci: 'failing', word: 'CI fails' }],
    elsewhere: [],
  },
  [`/v1/pulls/names/${PROJECT}`]: {
    pulls: [
      { repo: { owner: REPO.owner, name: REPO.name }, number: 42, title: 'Water the beds by a timer', ci: 'failing' },
    ],
    runs: [{ repo: { owner: REPO.owner, name: REPO.name }, id: 1002, name: 'Garden checks', ci: 'failing' }],
  },
  [`${REPO_AT}/42`]: PULL_PAGE,
  [`${REPO_AT}/42/files`]: FILES,
  [`${REPO_AT}/42/threads`]: THREADS,
  [`${REPO_AT}/runs`]: [RUN],
  [`${REPO_AT}/runs/1002`]: RUN,
  [`${REPO_AT}/jobs/5/log`]: LOG,
  [`${REPO_AT}/issues/12`]: ISSUE_PAGE,
  [`${REPO_AT}/12/poster`]: { id: 'github-1', login: 'dora-fake' },
};

/** What the machine's own list says of the project: a link in the pull request's own words is looked up here. */
const ON_GITHUB = {
  accounts: ['github-1'],
  repos: [{ path: '.', remote: `${HOME}.git`, provider: 'github' }],
};

const linked = (words: string): string => `${words} ${LINKS.pull}`;

/** The two versions of a changed file, by its path. */
const versions = (path: string | undefined): { readonly before: string; readonly after: string } =>
  path === GARDEN_BOOK.path ? GARDEN_BOOK : { before: BEDS_BEFORE, after: BEDS };

export const githubAnswer = (request: TransportRequest): TransportAnswer | undefined => {
  if (request.method === 'GET') {
    if (request.path.split('?')[0] === `${REPO_AT}/42/content`)
      return json({
        kind: 'text',
        text: versions(request.query?.path)[request.query?.side === 'base' ? 'before' : 'after'],
        sha: 'c'.repeat(40),
      });
    // The ferret's own change (Changes, Files): one Markdown file, its old text at `rev=head`, its new text in the folder.
    if (request.path.split('?')[0] === '/v1/ferrets/zoe/fs/changes')
      return json({
        repo: true,
        branch: 'main',
        changes: ['docs/beds.md', GARDEN_BOOK.path].map(path => ({ path, status: ' M', additions: 1, deletions: 1 })),
      });
    const path = request.query?.path;
    if (
      request.path.split('?')[0] === '/v1/ferrets/zoe/fs/file' &&
      (path === 'docs/beds.md' || path === GARDEN_BOOK.path)
    ) {
      const text = versions(path)[request.query?.rev === 'head' ? 'before' : 'after'];
      return json({ path, size: text.length, content: text });
    }
    if (request.path.split('?')[0] === '/v1/ferrets/zoe/fs/diff')
      return {
        status: 200,
        body: [
          'diff --git a/docs/beds.md b/docs/beds.md',
          '--- a/docs/beds.md',
          '+++ b/docs/beds.md',
          '@@ -1,1 +1,1 @@',
          '-# The old beds',
          '+# The beds and their hours',
          '',
        ].join('\n'),
        headers: { 'content-type': 'text/plain' },
      };
    const answer = ANSWERS[request.path];
    if (answer !== undefined) return json(answer);
    const under = base(request);
    const body = under?.body as Record<string, Record<string, unknown>> | undefined;
    if (request.path === '/v1/projects' && Array.isArray(under?.body))
      return json(under.body.map((row: { id?: unknown }) => (row.id === PROJECT ? { ...row, ...ON_GITHUB } : row)));
    if (request.path === '/v1/topics/A40' && body !== undefined)
      return json({ ...body, topic: { ...body.topic, premise: linked('The topic’s change:') } });
    if (request.path === '/v1/agendas/A60' && body !== undefined)
      return json({ ...body, agenda: { ...body.agenda, whereWeAre: linked('The item’s change:') } });
    if (request.path === '/v1/board/tasks/F12' && body !== undefined)
      return json({
        ...body,
        card: { ...body.card, progress: { now: linked('The task’s change:'), doneSoFar: '', next: '' } },
      });
    return under;
  }
  if (request.method === 'POST' && request.path === `${REPO_AT}/issues/12/comment`)
    return json({ kind: 'posted', id: '10', url: `${LINKS.issue}#issuecomment-10`, replayed: false }, 201);
  return base(request);
};
