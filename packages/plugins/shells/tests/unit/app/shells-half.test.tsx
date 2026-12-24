import { interact, mount, must } from '@ferretry/app/testing';
import type { AppHalf, PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { type ReactNode, Suspense } from 'react';
import app from '../../../app/index.ts';
import manifest from '../../../manifest.ts';

const HASH = `sha256-${'A'.repeat(43)}=`;
const SUMMARY = {
  name: 'web',
  kind: 'packages',
  locked: true,
  floating: false,
  narHash: HASH,
  build: 'not-built',
  usedBy: [],
};

interface Fake extends PluginClient {
  readonly calls: { route: string; init: unknown }[];
}

const fakeClient = (answers: Readonly<Record<string, unknown>>): Fake => {
  const calls: { route: string; init: unknown }[] = [];
  return {
    calls,
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (!(route in answers)) throw new Error(`no answer for ${route}`);
      return answers[route];
    },
    subscribe: () => () => {},
  } as unknown as Fake;
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

const open = async (client: Fake) => {
  const half = app.build?.({ manifest, client }) as AppHalf<typeof manifest>;
  const Settings = half.settings.shells as () => ReactNode;
  const view = await mount(
    <Suspense fallback={null}>
      <Settings />
    </Suspense>,
  );
  // Settings is loaded lazily, and on a busy machine its first import takes longer than a few turns: wait for the page.
  const deadline = Date.now() + 10_000;
  while (view.container.childElementCount === 0 && Date.now() < deadline) await settle();
  await settle();
  return view;
};

describe('the Shells half, bound to the shell', () => {
  it('builds only the shells Settings tab, over the one client it is handed', async () => {
    const half = app.build?.({ manifest, client: fakeClient({}) }) as AppHalf<typeof manifest>;
    expect(Object.keys(half.settings)).toEqual(['shells']);
    expect(Object.keys(half.screens ?? {})).toEqual([]);
  });

  it('shows nix and the shells from the two reads', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': { present: true, version: '2.24.0', path: '/nix/bin/nix' },
    });
    const view = await open(client);
    expect(view.container.querySelector('[data-testid="shells-nix"]')?.textContent).toContain('2.24.0');
    expect(view.container.querySelector('[data-shell="web"]')?.textContent).toContain('Not built');
    expect(client.calls.map(call => call.route).sort()).toEqual(['GET /v1/shells', 'GET /v1/shells/nix']);
    await view.unmount();
  });

  it('says why nix is missing, in the daemon’s words, and lists no shells', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': { present: false, consequence: 'Ferrets use the machine’s tools.', remedy: 'Install nix.' },
    });
    const view = await open(client);
    expect(view.container.querySelector('[data-testid="shells-nix"]')?.textContent).toContain('Install nix.');
    expect(view.container.textContent).toContain('No shells yet.');
    await view.unmount();
  });

  it('B5-24 Build shows it is working while the daemon builds, and the other shell buttons stay off', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': { present: true, version: '2.24.0', path: '/nix/bin/nix' },
      'POST /v1/shells/:name/build': {
        name: 'web',
        narHash: HASH,
        outcome: 'built',
        builtAt: '2026-11-08T00:00:00.000Z',
      },
    });
    const answer = client.call.bind(client) as (route: string, init?: unknown) => Promise<unknown>;
    client.call = (async (route: string, init?: unknown) => {
      if (route === 'POST /v1/shells/:name/build') await gate;
      return answer(route, init);
    }) as Fake['call'];
    const view = await open(client);
    const row = must(view.container.querySelector('[data-shell="web"]'), 'the web row');
    const buttons = () => [...row.querySelectorAll('button')];
    await interact(() =>
      must(
        buttons().find(button => button.textContent === 'Build'),
        'Build',
      ).click(),
    );
    const [build, again, remove] = buttons();
    expect(build?.getAttribute('aria-busy')).toBe('true');
    expect(build?.textContent).toBe('Building…');
    expect(again?.getAttribute('aria-busy')).toBeNull();
    expect(again?.disabled).toBe(true);
    expect(remove?.disabled).toBe(true);
    await interact(async () => {
      release();
      await gate;
    });
    await settle();
    expect(buttons().every(button => button.getAttribute('aria-busy') === null)).toBe(true);
    await view.unmount();
  });

  it('builds a shell through its own route by key', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': { present: true, version: '2.24.0', path: '/nix/bin/nix' },
      'POST /v1/shells/:name/build': {
        name: 'web',
        narHash: HASH,
        outcome: 'built',
        builtAt: '2026-11-08T00:00:00.000Z',
      },
    });
    const view = await open(client);
    const row = must(view.container.querySelector('[data-shell="web"]'), 'the web row');
    const build = must(
      [...row.querySelectorAll('button')].find(button => button.textContent === 'Build'),
      'the Build button',
    );
    await interact(() => build.click());
    await settle();
    const call = must(
      client.calls.find(entry => entry.route === 'POST /v1/shells/:name/build'),
      'the build call',
    );
    expect(call.init).toEqual({ params: { name: 'web' } });
    await view.unmount();
  });
});

describe('adding a shell is two separate presses', () => {
  it('picking and filling a flake asks nothing, Resolve only looks, and Add it sends the same request once', async () => {
    const request = { name: 'my-flake', item: { flake: 'github:me/shells/abc#web', floating: true } };
    const answer = {
      name: 'my-flake',
      lock: {
        format: 1,
        name: 'my-flake',
        source: { kind: 'flake', ref: request.item.flake, rev: 'b'.repeat(40), narHash: HASH },
        resolvedAt: '2026-11-20T12:00:00Z',
        floating: true,
      },
    };
    const client = fakeClient({
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': { present: true, version: '2.24.0', path: '/nix/bin/nix' },
      'POST /v1/shells/preview': answer,
      'POST /v1/shells': answer,
    });
    const view = await open(client);
    const posts = () => client.calls.filter(call => call.route.startsWith('POST'));
    const press = async (element: Element | null | undefined, what: string) => {
      await interact(() => must(element as HTMLElement | null | undefined, what).click());
      await settle();
    };
    const button = (words: string) =>
      [...view.container.querySelectorAll('button')].find(each => each.textContent?.trim() === words);
    const fill = async (index: number, value: string) => {
      const field = must(
        view.container.querySelectorAll<HTMLInputElement>('[data-testid="shells-add"] input.kt-input')[index],
        'the field',
      );
      await interact(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await press(view.container.querySelector('[role="combobox"][aria-label="Made from"]'), 'Made from');
    await press(
      [...document.querySelectorAll('[role="option"]')].find(each => each.textContent?.includes('A flake reference')),
      'the flake option',
    );
    await fill(0, request.name);
    await fill(1, request.item.flake);
    await press(view.container.querySelector('[data-testid="shells-add"] [role="switch"]'), 'Floating');
    expect(posts(), 'nothing is resolved before the owner asks').toEqual([]);

    await press(button('Resolve and look'), 'Resolve and look');
    expect(posts(), 'Resolve looks and adds nothing').toEqual([
      { route: 'POST /v1/shells/preview', init: { body: request } },
    ]);

    await press(button('Add it'), 'Add it');
    expect(posts().slice(1), 'Add sends what was looked at, once').toEqual([
      { route: 'POST /v1/shells', init: { body: request } },
    ]);
    await view.unmount();
  });
});

describe('a HELD save is not said to be done', () => {
  const LOCK = {
    format: 1,
    name: 'web',
    source: { kind: 'flake', ref: 'github:me/shells/abc#web', rev: 'b'.repeat(40), narHash: HASH },
    resolvedAt: '2026-11-20T12:00:00Z',
    floating: false,
  };
  const NIX = { present: true, version: '2.24.0', path: '/nix/bin/nix' };
  // The daemon's own sentence (shellLoosens): small letter, no full stop.
  const WAITS = 'a new shell will build packages git, jq';

  const press = async (view: Awaited<ReturnType<typeof open>>, words: string) => {
    const button = [...view.container.querySelectorAll('button')].find(each => each.textContent?.trim() === words);
    await interact(() => must(button, words).click());
    await settle();
  };
  const note = (view: Awaited<ReturnType<typeof open>>) =>
    view.container.querySelector('[data-testid="shells-note"]')?.textContent ?? '';

  it('a held relock says it is waiting for the owner, not "Re-locked", and what to do next', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': NIX,
      'GET /v1/shells/:name': { name: 'web', item: { packages: ['git'], floating: false }, summary: SUMMARY },
      'POST /v1/shells/preview': { name: 'web', lock: LOCK },
      'POST /v1/shells/:name/relock': { name: 'web', lock: LOCK, held: [WAITS] },
    });
    const view = await open(client);
    await press(view, 'Resolve again');
    await press(view, 'Re-lock it');
    expect(note(view)).toContain('web is not re-locked yet.');
    expect(note(view)).toContain(`“${WAITS}”`);
    expect(note(view)).toContain('Settings › Files');
    expect(note(view)).toContain('press Resolve again on web, then Re-lock it.');
    expect(note(view)).not.toContain('Re-locked web');
    await view.unmount();
  });

  it('a relock that is in effect still says "Re-locked <name>."', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': NIX,
      'GET /v1/shells/:name': { name: 'web', item: { packages: ['git'], floating: false }, summary: SUMMARY },
      'POST /v1/shells/preview': { name: 'web', lock: LOCK },
      'POST /v1/shells/:name/relock': { name: 'web', lock: LOCK },
    });
    const view = await open(client);
    await press(view, 'Resolve again');
    await press(view, 'Re-lock it');
    expect(note(view)).toBe('Re-locked web.');
    await view.unmount();
  });

  const addFlow = async (added: Record<string, unknown>) => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
      'POST /v1/shells': added,
    });
    const view = await open(client);
    const field = must(
      view.container.querySelectorAll<HTMLInputElement>('[data-testid="shells-add"] input.kt-input')[0],
      'the name field',
    );
    const second = must(
      view.container.querySelectorAll<HTMLInputElement>('[data-testid="shells-add"] input.kt-input')[1],
      'the packages field',
    );
    for (const [input, value] of [
      [field, 'tools'],
      [second, 'git jq'],
    ] as const)
      await interact(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await press(view, 'Resolve and look');
    await press(view, 'Add it');
    return view;
  };

  it('a held add says it is waiting and NOT pinned yet, and how it gets pinned', async () => {
    const view = await addFlow({ name: 'tools', lock: LOCK, held: [WAITS] });
    expect(note(view)).toContain('tools is not pinned yet.');
    expect(note(view)).toContain(`“${WAITS}”`);
    expect(note(view)).toContain('Settings › Files');
    expect(note(view)).toContain('press Resolve again on tools, then Re-lock it.');
    expect(note(view)).not.toContain('Added tools');
    await view.unmount();
  });

  it('an add that is in effect still says "Added <name>."', async () => {
    const view = await addFlow({ name: 'tools', lock: LOCK });
    expect(note(view)).toBe('Added tools.');
    await view.unmount();
  });
});

describe('the first read of the shells list', () => {
  it('draws a panel loader while the list is out, and no top bar for it', async () => {
    const waiting = { ...fakeClient({}), call: () => new Promise(() => undefined) } as unknown as Fake;
    const view = await open(waiting);
    expect(view.container.querySelector('[data-loading="panel"]')?.textContent).toContain('Loading shells');
    expect(view.container.querySelector('[data-loading="background"]')).toBeNull();
    await view.unmount();
  });
});

describe('a failed read releases the top bar', () => {
  it('shows the error and holds no background load once the reads have failed', async () => {
    const view = await open(fakeClient({}));
    expect(view.container.querySelector('[data-testid="shells-error"]')).not.toBeNull();
    expect(view.container.querySelector('[data-loading="background"]')).toBeNull();
    await view.unmount();
  });
});
