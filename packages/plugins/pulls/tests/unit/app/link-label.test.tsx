import { afterEach, describe, expect, it, jest } from 'bun:test';
import type { LinkPlace } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import type { PullsClient } from '../../../app/lib/client.ts';
import { LinkNamesStore, SETTLE_MS } from '../../../app/lib/link-names.ts';
import { ownPagesFor } from '../../../app/lib/own-pages.ts';
import type { Thing } from '../../../app/lib/thing.ts';
import { LINK_NAMES_ROUTE, type LinkNames, PullsChanged } from '../../../contract/index.ts';

// These rows need a page's window; alone, no other file has made one yet.
ensureDom();

const PROJECT = '11111111-1111-4111-8111-111111111111';
const repo = { owner: 'octo', name: 'demo' };
const FERRET: LinkPlace = { ferret: 'f1' };
const PULL: Thing = { kind: 'pull', project: PROJECT, ...repo, number: 9 };
const named = (title: string, ci: LinkNames['pulls'][number]['ci'] = 'running'): LinkNames => ({
  pulls: [{ repo, number: 9, title, ci }],
  runs: [{ repo, id: 52, name: 'Garden checks', ci: 'failing' }],
});
const tick = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

function daemonOf(names: LinkNames | Error) {
  const calls: string[] = [];
  const listeners = new Set<(payload: { project: string }) => void>();
  const state = {
    names,
    changed: () => {
      for (const listener of listeners) listener({ project: PROJECT });
    },
    listeners,
  };
  const client: PullsClient = {
    call: (async (route: string) => {
      calls.push(route);
      if (route !== LINK_NAMES_ROUTE)
        return {
          outcome: 'project',
          project: PROJECT,
          name: 'harbor',
          watch: true,
          repos: [{ repo: { provider: 'github', ...repo }, ci: 'not-read', word: 'Not read yet' }],
          elsewhere: [],
        };
      if (state.names instanceof Error) throw state.names;
      return state.names;
    }) as PullsClient['call'],
    subscribe: ((event: unknown, listener: (payload: { project: string }) => void) => {
      if (event !== PullsChanged) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    }) as unknown as NonNullable<PullsClient['subscribe']>,
  };
  return { client, calls, state };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('what the thing of a link is called', () => {
  it('is the pull request’s title with a sign for its CI, and the sign alone follows it', async () => {
    jest.useFakeTimers();
    const { client, state } = daemonOf(named('Water the roses'));
    const pages = ownPagesFor({ client, daemon: 'studio' });
    const stop = pages.watch(FERRET, () => {});
    await tick();
    const page = pages.find('https://github.com/octo/demo/pull/9', FERRET);
    expect([page?.name, page?.title]).toEqual(['Pull request octo/demo#9', 'Water the roses']);
    const view = await mount(<p>{page?.label?.() as ReactNode}</p>);
    const label = () => view.container.querySelector('[data-link-label]');
    expect(label()?.textContent).toBe('#9 Water the roses, CI running');
    state.names = named('Another title', 'passing');
    state.changed();
    await interact(async () => {
      jest.advanceTimersByTime(SETTLE_MS);
      await tick();
    });
    expect(label()?.textContent).toBe('#9 Water the roses, CI passing');
    // A link drawn from now on has the new words.
    expect(pages.find('https://github.com/octo/demo/pull/9', FERRET)?.title).toBe('Another title');
    await view.unmount();
    stop();
    expect(state.listeners.size).toBe(0);
  });

  it('a run has its workflow’s name; an issue, an unknown number and a daemon that does not know keep their own words', async () => {
    const { client, state } = daemonOf(named('Water the roses'));
    const pages = ownPagesFor({ client, daemon: 'studio' });
    const stop = pages.watch(FERRET, () => {});
    await tick();
    const label = (path: string) => pages.find(`https://github.com/octo/demo/${path}`, FERRET)?.label;
    const view = await mount(<p>{label('actions/runs/52')?.() as ReactNode}</p>);
    expect(view.container.textContent).toBe('CI Garden checks, CI failing');
    await view.unmount();
    expect(label('issues/9')).toBeUndefined();
    expect(label('pull/10')).toBeUndefined();
    stop();
    state.names = new Error('not found');
    const old = ownPagesFor({ client: { ...client }, daemon: 'studio' });
    const end = old.watch(FERRET, () => {});
    await tick();
    const page = old.find('https://github.com/octo/demo/pull/9', FERRET);
    expect(page?.name).toBe('Pull request octo/demo#9');
    expect(page?.title).toBeUndefined();
    expect(page?.label).toBeUndefined();
    end();
  });

  it('a long title is cut, and a hidden character in one is a sign in the label and not in the tooltip', async () => {
    const { client } = daemonOf(named(`x\u202Ey ${'long '.repeat(30)}`));
    const pages = ownPagesFor({ client, daemon: 'studio' });
    const stop = pages.watch(FERRET, () => {});
    await tick();
    const page = pages.find('https://github.com/octo/demo/pull/9', FERRET);
    expect(page?.title).toBeUndefined();
    const view = await mount(<p>{page?.label?.() as ReactNode}</p>);
    expect(view.container.textContent).toContain('<U+202E>');
    expect(view.container.textContent).toContain('…');
    expect(view.container.textContent).not.toContain('\u202E');
    await view.unmount();
    stop();
  });

  it('asks the daemon once for many links, and not again and again while a project keeps moving', async () => {
    jest.useFakeTimers();
    const { client, calls, state } = daemonOf(named('Water the roses'));
    const store = new LinkNamesStore(client, () => 0);
    const stops = [store.watch(PROJECT, () => {}), store.watch(PROJECT, () => {})];
    await tick();
    expect(calls).toHaveLength(1);
    for (let times = 0; times < 20; times += 1) state.changed();
    jest.advanceTimersByTime(SETTLE_MS);
    await tick();
    expect(calls).toHaveLength(2);
    expect(store.of(PULL)?.title).toBe('Water the roses');
    // Nobody looks: a change waits for the next link drawn.
    for (const stop of stops) stop();
    jest.advanceTimersByTime(SETTLE_MS * 2);
    expect(calls).toHaveLength(2);
  });
});
