import { afterEach, describe, expect, it } from 'bun:test';
import type { LinkPlace } from '@ferretry/app';
import { ownPagesFor } from '../../../app/lib/own-pages.ts';
import { FRESH_MS, ProjectRepos, RETRY_MS, repoKey } from '../../../app/lib/project-repos.ts';
import type { PullsClient } from '../../../app/lib/client.ts';
import { PULLS_OWN_PAGES_HOOK, PULLS_PROVIDED_APP_HOOKS } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const FERRET: LinkPlace = { ferret: 'f1' };
const row = (owner: string, name: string, over: Record<string, unknown> = {}) => ({
  repo: { provider: 'github', owner, name },
  ci: 'not-read',
  word: 'Not read yet',
  ...over,
});
const answerOf = (...repos: unknown[]) => ({
  outcome: 'project',
  project: PROJECT,
  name: 'harbor',
  watch: true,
  repos,
  elsewhere: [],
});
const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
};

/** A daemon that answers what `next` says and counts the asking. */
function daemonOf(first: unknown) {
  const calls: string[] = [];
  const state = { next: first, changed: () => {}, subscribed: 0 };
  const client: PullsClient = {
    call: (async (route: string) => {
      calls.push(route);
      if (state.next instanceof Error) throw state.next;
      return state.next;
    }) as PullsClient['call'],
    subscribe: ((_event: unknown, listener: () => void) => {
      state.subscribed += 1;
      state.changed = listener;
      return () => {
        state.subscribed -= 1;
      };
    }) as unknown as NonNullable<PullsClient['subscribe']>,
  };
  return { client, calls, state };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe('the action Pulls gives the app’s links', () => {
  it('has the shape its contract says, and nothing else passes', () => {
    const fits = PULLS_PROVIDED_APP_HOOKS[PULLS_OWN_PAGES_HOOK];
    const client: PullsClient = { call: (async () => ({})) as PullsClient['call'] };
    expect(fits(ownPagesFor({ client, daemon: 'studio' }))).toBe(true);
    for (const other of [undefined, null, () => undefined, { claims: () => true }]) expect(fits(other)).toBe(false);
  });
});

describe('where a link to GitHub leads', () => {
  it('to our own page for a repository of the project, however its name is spelled; every other one stays GitHub’s', async () => {
    const { client } = daemonOf(
      answerOf(
        row('Octo', 'demo', { folder: 'demo' }),
        row('octo', 'locked', { needsAccount: true }),
        // Attached from outside the project's folder: our page could not read it.
        row('octo', 'attached', { folder: '/srv/attached' }),
      ),
    );
    const pages = ownPagesFor({ client, daemon: 'studio' });
    const link = 'https://github.com/octo/Demo/pull/9#issuecomment-4';
    expect(pages.claims(link)).toBe(true);
    // Nothing is known before somebody looks at a link here.
    expect(pages.find(link, FERRET)).toBeUndefined();
    stops.push(pages.watch(FERRET, () => {}));
    await tick();
    for (const outside of ['locked', 'attached', 'unknown'])
      expect(pages.find(`https://github.com/octo/${outside}/pull/9`, FERRET)).toBeUndefined();
    const page = pages.find(link, FERRET);
    expect(page?.name).toBe('Pull request Octo/demo#9');
    expect(page?.to).toBe(`/d/studio/pulls/${PROJECT}/Octo~demo/9?comment=issuecomment-4&from=link`);
    // What a drawn link watches is a value that stands still, however often it is looked at.
    expect(pages.version(FERRET)).toBe(pages.version(FERRET));
    for (const other of [
      'https://github.com/someone/else/pull/9',
      'https://github.com/octo/locked/pull/9',
      'https://example.org/octo/demo/pull/9',
    ])
      expect(pages.find(other, FERRET)).toBeUndefined();
    // Another ferret's place knows nothing of this one's project.
    expect(pages.find(link, { ferret: 'f2' })).toBeUndefined();
    // No chat is on screen here, so the page is gone to whole.
    expect(page?.here()).toBe(false);
  });

  it('a run and its job, and an issue, each to its page', async () => {
    const { client } = daemonOf(answerOf(row('octo', 'demo')));
    const pages = ownPagesFor({ client, daemon: 'studio' });
    stops.push(pages.watch(FERRET, () => {}));
    await tick();
    const to = (href: string) => pages.find(href, FERRET)?.to;
    expect(to('https://github.com/octo/demo/actions/runs/52/attempts/2')).toContain('attempt=2');
    expect(to('https://github.com/octo/demo/actions/runs/52/job/7')).toContain('/runs/52?job=7');
    expect(to('https://github.com/octo/demo/issues/3#issuecomment-8')).toContain('comment=issuecomment-8');
    expect(to('https://github.com/octo/demo/pull/3/files')).toContain('tab=files');
  });

  it('reads nothing for an address it does not claim', () => {
    const { client, calls } = daemonOf(answerOf());
    expect(ownPagesFor({ client, daemon: 'studio' }).claims('https://github.com/octo/demo')).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('the repositories of a place', () => {
  it('asks the daemon once for many links, again after five minutes, and sooner after a failure', async () => {
    const { client, calls, state } = daemonOf(answerOf(row('octo', 'demo')));
    let now = 0;
    const store = new ProjectRepos(client, () => now);
    const look = async () => {
      stops.push(store.watch(FERRET, () => {}));
      await tick();
    };
    await look();
    await look();
    expect(calls).toHaveLength(1);
    now = FRESH_MS;
    state.next = new Error('offline');
    await look();
    expect(calls).toHaveLength(2);
    // The last good answer stands.
    expect(store.known(FERRET).answer?.repos.has('octo/demo')).toBe(true);
    now += RETRY_MS;
    state.next = answerOf();
    await look();
    expect(calls).toHaveLength(3);
    expect(store.known(FERRET).answer?.repos.size).toBe(0);
  });

  it('a project that changes is read again, also when it changes in the middle of a read; nobody looking ends the listening', async () => {
    const { client, calls, state } = daemonOf(answerOf(row('octo', 'demo')));
    const store = new ProjectRepos(client, () => 0);
    let told = 0;
    const stop = store.watch(FERRET, () => {
      told += 1;
    });
    state.changed();
    await tick();
    await tick();
    expect(calls).toHaveLength(2);
    expect(told).toBe(2);
    state.next = answerOf(row('octo', 'other'));
    state.changed();
    await tick();
    expect([...(store.known(FERRET).answer?.repos.keys() ?? [])]).toEqual(['octo/other']);
    expect(state.subscribed).toBe(1);
    stop();
    expect(state.subscribed).toBe(0);
  });

  it('a ferret outside every project has none', async () => {
    const { client } = daemonOf({ outcome: 'unavailable', why: 'no-project', message: 'none' });
    const store = new ProjectRepos(client);
    stops.push(store.watch(FERRET, () => {}));
    await tick();
    expect(store.known(FERRET).answer).toBeUndefined();
  });

  it('a project page takes the project’s own GitHub repositories that an account can read', async () => {
    const place: LinkPlace = { project: PROJECT };
    const { client, state } = daemonOf([
      { id: 'another', repos: [{ remote: 'https://github.com/octo/theirs', account: 'a' }] },
      {
        id: PROJECT,
        repos: [
          { remote: 'https://github.com/octo/demo.git', account: 'a' },
          { remote: 'https://github.com/octo/unlinked' },
          { remote: 'https://git.example.org/octo/elsewhere', account: 'a' },
          { account: 'a' },
        ],
      },
    ]);
    const store = new ProjectRepos(client);
    stops.push(store.watch(place, () => {}));
    await tick();
    expect([...(store.known(place).answer?.repos.keys() ?? [])]).toEqual(['octo/demo']);
    state.next = [{ id: PROJECT, accounts: ['a'], repos: [{ remote: 'https://github.com/octo/unlinked' }] }];
    state.changed();
    await tick();
    expect([...(store.known(place).answer?.repos.keys() ?? [])]).toEqual(['octo/unlinked']);
    state.next = [];
    state.changed();
    await tick();
    expect(store.known(place).answer).toBeUndefined();
  });

  it('knows a repository by its name in small letters', () => {
    expect(repoKey({ owner: 'Octo', name: 'Demo' })).toBe('octo/demo');
  });
});
