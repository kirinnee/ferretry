/**
 * One machine with a ferret whose `gh` asks: the real runner, the real wiring of the question, the real seam check with its pass, a
 * GitHub that answers what the test put there, and a clock the test drives.
 */
import type { RaiseInput } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { deviceStanding, ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { CallContext } from '@ferretry/kernel/contract';
import { fixedClock, MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  GhAsksState,
  type GhLeaveLine,
  type GhRules,
  type GhRunAnswer,
  type GitRunSpec,
  MergeClaimsState,
  MergeGrantsState,
  MergeRequestsState,
  type RowSettings,
  rulesOnceAsked,
} from '../../contract/index.ts';
import { AskPasses } from '../../daemon/features/gh-ask/passes.ts';
import { GhRunner } from '../../daemon/features/gh-run/gh-runner.ts';
import { mergeWiring } from '../../daemon/features/merge-consent/wiring.ts';
import { checkGhArgs } from '../../daemon/lib/gh-guard.ts';
import { fakeCheckouts } from '../unit/fake-checkouts.ts';

export const ACCOUNT = 'github-4242';
const PROJECT = '00000000-0000-4000-8000-000000000001';
export const MAIN = 'a'.repeat(40);
export const NEXT = 'b'.repeat(40);
const as = (ferret: string | undefined, ask = ''): CallContext =>
  ({
    ...(ferret === undefined ? deviceStanding('phone') : ferretStanding(ferret as never)),
    params: new Map([['ask', ask]]),
  }) as unknown as CallContext;
const said = ({ body }: { readonly body: unknown }): GhLeaveLine[] =>
  (JSON.parse(String(body)) as { leaves: GhLeaveLine[] }).leaves;
/** What the stub agenda's own clock starts at. */
const AGENDA_START = '2026-12-08T12:00:00.000Z';
/** As the app sends it: with the version of the words it was given to. */
export const ALLOW = { effect: 'choose', choice: 'Allow once', version: 1 } as const;
export const NO = { effect: 'choose', choice: 'No' } as const;

const FILE = '/repos/acme/app/contents/.github/workflows/release.yml';
/** GitHub as it stands at the start: one branch, one tag, one release, one workflow and one of each thing that can be deleted. */
const github = (): Record<string, unknown> => ({
  '/repos/acme/app': { owner: { login: 'acme' }, default_branch: 'main', visibility: 'public', private: false },
  '/repos/acme/app/commits/heads/main': { sha: MAIN },
  '/repos/acme/app/commits/heads/next': { sha: NEXT },
  '/repos/acme/app/commits/tags/v1': { sha: MAIN },
  [`/repos/acme/app/commits/${NEXT}`]: { sha: NEXT },
  '/repos/acme/app/releases/tags/v1': {
    id: 7,
    tag_name: 'v1',
    name: 'First',
    body: 'old notes',
    draft: false,
    prerelease: false,
    target_commitish: 'main',
    published_at: '2026-12-01T00:00:00Z',
    assets: [{ id: 71, name: 'app.zip', size: 1234, updated_at: '2026-12-01T00:00:00Z' }],
  },
  '/repos/acme/app/releases?per_page=100&page=1': [{ id: 7, tag_name: 'v1', draft: false }],
  '/repos/acme/app/actions/workflows/release.yml': {
    id: 9,
    name: 'Release',
    path: '.github/workflows/release.yml',
    state: 'active',
  },
  [`${FILE}?ref=${MAIN}`]: { sha: 'file-1' },
  [`${FILE}?ref=main`]: { sha: 'file-1' },
  [`${FILE}?ref=${NEXT}`]: { sha: 'file-2' },
  '/repos/acme/app/actions/variables/REGION': { name: 'REGION', value: 'west', updated_at: '2026-12-01T00:00:00Z' },
  '/repos/acme/app/actions/secrets/KEY': {
    name: 'KEY',
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  },
  '/repos/acme/app/labels/bug': { id: 5, name: 'bug', color: 'f00', description: 'It is broken' },
  '/repos/acme/app/issues/12': {
    id: 12,
    title: 'It does not start',
    state: 'open',
    comments: 3,
    updated_at: '2026-12-01T00:00:00Z',
  },
});

export function world(acts: RowSettings = {}) {
  const store = new StubAsksV2Store();
  const clock = fixedClock(AGENDA_START);
  const disk = new MemoryStateFolder(() => clock.nowMs());
  const state = disk.port([MergeClaimsState, MergeGrantsState, MergeRequestsState, GhAsksState]);
  const told: { ferret: string; text: string }[] = [];
  const sent: (readonly string[])[] = [];
  /** What the security log says of a yes that lasts. */
  const log: { event: { kind: string }; actor: object; detail: Record<string, unknown> }[] = [];
  const audits: { outcome: string; detail: Record<string, unknown> }[] = [];
  const w = {
    rules: { rows: acts, damaged: false } as GhRules,
    github: github(),
    /** Set: every read answers this. */
    status: undefined as number | undefined,
    agenda: true,
    repos: ['acme/app'],
    secret: 'hunter2-hunter2',
    exitCode: 0,
    beforeSend: undefined as (() => void) | undefined,
    /** The paired devices; `undefined`: Access is off. */
    devices: ['phone'] as readonly string[] | undefined,
  };
  const asks = () => {
    if (!w.agenda) return undefined;
    // The stub's agenda has a clock of its own, in seconds: it follows the machine's.
    store.clock = Math.max(store.clock, Math.floor((clock.nowMs() - Date.parse(AGENDA_START)) / 1_000));
    return view;
  };
  const plain = store.view('git-accounts');
  const raise = plain.raise.bind(plain);
  const raised: RaiseInput[] = [];
  const view = Object.assign(plain, {
    raise: async (input: RaiseInput, meta: Parameters<typeof raise>[1]) => {
      raised.push(input);
      return await raise(input, meta);
    },
    tell: async (ferret: string, text: string, sendId: string) => {
      if (store.told.has(sendId)) return 'known' as const;
      store.told.add(sendId);
      told.push({ ferret, text });
      return 'queued' as const;
    },
  });
  const api = async (_account: unknown, call: { path: string }) => {
    if (w.status !== undefined) return { status: w.status, body: {}, headers: {} };
    const body = await w.github[call.path];
    return body === undefined ? { status: 404, body: {}, headers: {} } : { status: 200, body, headers: {} };
  };
  /** The daemon's half: built again on the same disk and agenda, it is a restart. */
  const build = () => {
    const passes = new AskPasses();
    const wired = mergeWiring({
      state,
      clock,
      stopping: () => false,
      ferrets: () =>
        ({ get: async (id: string) => ({ name: id }), resolve: async () => ({ kind: 'unknown' }) }) as never,
      projects: () => undefined,
      asks,
      board: () => undefined,
      loops: () => undefined,
      api,
      devices: async () => w.devices?.map(id => ({ id })),
      rules: () => w.rules,
      rulesMoved: listener => {
        moved = listener;
      },
      audit: async draft => void log.push(draft as never),
      passes,
    });
    const account = {
      id: ACCOUNT,
      provider: 'github',
      host: 'github.com',
      hostUserId: '4242',
      login: 'octo',
      scopes: [],
      keys: {},
    };
    const runner = new GhRunner({
      rules: () => w.rules,
      commonDirectory: fakeCheckouts([{ path: '/w', repos: [{ path: '.' }] }] as never),
      help: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      accounts: {
        list: async () => [account] as never,
        api,
        // The seam as the service has it: the pass is used up at the last look, and the rows are read then.
        run: async (id: never, spec: GitRunSpec) => {
          w.beforeSend?.();
          checkGhArgs(spec.args, rulesOnceAsked(w.rules, passes.spend(spec.pass, id, spec.args)), spec.forFerret);
          sent.push(spec.args);
          return { exitCode: w.exitCode, stdout: 'done', stderr: '' };
        },
      },
      consent: wired.consent,
      asking: wired.asking,
      projects: async () =>
        [
          {
            id: PROJECT,
            name: 'app',
            path: '/w',
            accounts: [ACCOUNT],
            repos: w.repos.map((repo, at) => ({
              path: at === 0 ? '.' : `sub${at}`,
              remote: `https://github.com/${repo}`,
              provider: 'github',
            })),
          },
        ] as never,
      workFolder: async () => '/w',
      holdsSecret: async text => text.includes(w.secret),
      audit: async draft => void audits.push(draft as never),
    });
    return { runner, asking: wired.asking, routes: wired.routes };
  };
  let moved = (): void => undefined;
  let half = build();
  /** Runs a command to its answer, letting the time pass that it waits. */
  const gh = async (argv: readonly string[], ferret: string | null = 'willow'): Promise<GhRunAnswer> => {
    let done = false;
    const running = half.runner
      .run(ferret === null ? { actor: { kind: 'host' } } : { actor: { kind: 'host' }, ferret }, {
        argv: [...argv],
        cwd: '/w',
      })
      .finally(() => {
        done = true;
      });
    running.catch(() => undefined);
    while (!done) {
      for (let turn = 0; turn < 20 && !done; turn += 1) await new Promise(next => setImmediate(next));
      if (!done) await clock.advance(1_000);
    }
    return await running;
  };
  const settle = async (ms = 10_000): Promise<void> => {
    for (let left = ms; left > 0; left -= 1_000) {
      await clock.advance(1_000);
      for (let turn = 0; turn < 5; turn += 1) await new Promise(next => setImmediate(next));
    }
  };
  let acts2 = 0;
  const answer = async (id: string, said: object, by = 'device:phone'): Promise<void> => {
    asks();
    acts2 += 1;
    await store.view('agenda').answer(id as never, said as never, { requestId: `a${acts2}`, by });
  };
  return Object.assign(w, {
    store,
    /** What the daemon's half holds of Asks. */
    view,
    clock,
    disk,
    state,
    told,
    raised,
    sent,
    audits,
    log,
    gh,
    settle,
    answer,
    /** The same, with the machine's clock at the moment of the press: the stub agenda's own runs a second ahead with each act. */
    press: async (id: string, said: object, by?: string): Promise<void> => {
      await answer(id, said, by);
      await clock.advance(Math.max(0, Date.parse(AGENDA_START) + store.clock * 1_000 - clock.nowMs()));
    },
    /** The newest question. */
    last: () => [...store.asks.values()].at(-1)?.full,
    open: () => [...store.asks.values()].filter(each => each.full.state === 'open').map(each => each.full.id),
    /** The person sets rows: the config file moved. */
    set: async (rows: RowSettings, damaged = false) => {
      w.rules = { rows, damaged };
      moved();
      for (let turn = 0; turn < 20; turn += 1) await new Promise(next => setImmediate(next));
    },
    /** The page's own calls, as a paired device unless a ferret makes them. */
    leaves: async (ferret?: string) => said(await half.routes['GET /v1/git-accounts/gh-leaves'](as(ferret))),
    takeBack: async (ask: string, ferret?: string) =>
      said(await half.routes['DELETE /v1/git-accounts/gh-leaves/:ask'](as(ferret, ask))),
    ended: async (ferret: string) => await half.asking.ended(ferret),
    restart: async () => {
      half = build();
      await settle(3_000);
    },
  });
}

/** The everyday rows at Ask me, and what they are about. */
export const EVERYDAY_ASKS = { work: 'ask', draft: 'ask', branch: 'ask', label: 'ask' } as const;

export const everyday = () => {
  const w = world(EVERYDAY_ASKS);
  w.github['/repos/acme/app/pulls/41'] = {
    id: 41,
    title: 'A bench by the pond',
    body: 'Old words',
    state: 'open',
    draft: true,
    locked: false,
    labels: [{ name: 'bug' }],
    assignees: [{ login: 'octo' }],
    milestone: { number: 3 },
    head: { ref: 'bench', sha: NEXT, repo: { full_name: 'acme/app', default_branch: 'main' } },
    base: { ref: 'main', repo: { full_name: 'acme/app' } },
  };
  w.github['/repos/acme/app/issues/41'] = { id: 41, title: 'A bench by the pond', state: 'open', pull_request: {} };
  w.github['/repos/acme/app/commits/heads/bench'] = { sha: NEXT };
  w.github['/repos/acme/app/actions/runs/900'] = {
    id: 900,
    name: 'Tests',
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'bench',
    head_sha: NEXT,
    run_attempt: 1,
  };
  w.github['/repos/acme/app/actions/runs/901'] = { id: 901, name: 'Tests', status: 'queued', conclusion: null };
  w.github['/repos/acme/app/actions/jobs/77'] = { id: 77, run_id: 900, name: 'unit' };
  return w;
};
