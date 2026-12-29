import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, mount, must, noteClientDaemon } from '@ferretry/app/testing';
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
  /** Says a `kernel.config-changed` frame to every page that subscribed. */
  emit(frame: { plugin: string; path: string; state: string; etag: string }): void;
  /** How many subscriptions are open now. */
  listening(): number;
}

const fakeClient = (answers: Readonly<Record<string, unknown>>): Fake => {
  const calls: { route: string; init: unknown }[] = [];
  const listeners = new Set<(frame: never) => void>();
  return {
    calls,
    emit: (frame: unknown) => {
      for (const listener of [...listeners]) (listener as (frame: unknown) => void)(frame);
    },
    listening: () => listeners.size,
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (!(route in answers)) throw new Error(`no answer for ${route}`);
      return answers[route];
    },
    subscribe: (_event: unknown, listener: (frame: never) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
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

  it('draws one Decide line for a shell whose file the machine holds, with no note of its own, and Decide opens that Request', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': { present: true, version: '2.24.0', path: '/nix/bin/nix' },
    });
    noteClientDaemon(client, 'm');
    const view = await open(client);
    expect(view.container.querySelector('[data-held-decide]')).toBeNull();
    await interact(() => publishHeldFiles('m', new Map([['shells/web.yaml', 'A7']])));
    expect(view.container.querySelector('[data-held-decide]')?.textContent).toContain('Waiting for your OK');
    expect(view.container.textContent).not.toContain('Settings');
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-held-decide-button]'), 'Decide').click(),
    );
    expect(requestOpens.take('m')).toBe('A7');
    await interact(() => publishHeldFiles('m', undefined));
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
    expect(note(view)).toContain('web is not pinned yet.');
    expect(note(view)).toContain(`“${WAITS}”`);
    expect(note(view)).not.toContain('Settings');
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

  const openWith = open;
  const addNamed = async (view: Awaited<ReturnType<typeof open>>, name: string) => {
    const [first, second] = view.container.querySelectorAll<HTMLInputElement>(
      '[data-testid="shells-add"] input.kt-input',
    );
    for (const [input, value] of [
      [must(first, 'the name field'), name],
      [must(second, 'the packages field'), 'git jq'],
    ] as const)
      await interact(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await press(view, 'Resolve and look');
    await press(view, 'Add it');
  };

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
    expect(note(view)).not.toContain('Settings');
    expect(note(view)).toContain('press Resolve again on tools, then Re-lock it.');
    expect(note(view)).not.toContain('Added tools');
    await view.unmount();
  });

  const frame = (path: string, state: string, plugin = 'shells') => ({ plugin, path, state, etag: 'e1' });
  const TOOLS_ROW = { ...SUMMARY, name: 'tools', locked: false, narHash: undefined };
  const rows = (view: Awaited<ReturnType<typeof open>>) =>
    [...view.container.querySelectorAll('[data-shell]')].map(row => row.getAttribute('data-shell'));

  it('a held add, then the owner allows it in the card over this page: the list is read again, the row and Resolve again are there, the note no longer says waiting', async () => {
    const answers: Record<string, unknown> = {
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
      'POST /v1/shells': { name: 'tools', lock: LOCK, held: [WAITS] },
    };
    const client = fakeClient(answers);
    const view = await openWith(client);
    await addNamed(view, 'tools');
    expect(note(view)).toContain('is not pinned yet.');
    expect(rows(view)).toEqual([]);
    expect(note(view)).toContain('A change is waiting');
    // The owner presses Allow: the shell is in the file now, and the kernel says so.
    answers['GET /v1/shells'] = { shells: [TOOLS_ROW] };
    await interact(() => client.emit(frame('shells/tools.yaml', 'valid')));
    await settle();
    expect(rows(view)).toEqual(['tools']);
    expect(
      [...must(view.container.querySelector('[data-shell="tools"]'), 'the row').querySelectorAll('button')].map(
        b => b.textContent,
      ),
    ).toContain('Resolve again');
    expect(note(view)).toBe('tools is not pinned yet. Press Resolve again on tools, then Re-lock it.');
    expect(note(view)).not.toContain('waiting');
    await view.unmount();
  });

  it('a held add the owner REFUSES (frame absent): the note goes away and there is no row', async () => {
    const answers: Record<string, unknown> = {
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
      'POST /v1/shells': { name: 'tools', lock: LOCK, held: [WAITS] },
    };
    const client = fakeClient(answers);
    const view = await openWith(client);
    await addNamed(view, 'tools');
    await interact(() => client.emit(frame('shells/tools.yaml', 'absent')));
    await settle();
    expect(view.container.querySelector('[data-testid="shells-note"]')).toBeNull();
    expect(rows(view)).toEqual([]);
    await view.unmount();
  });

  it('a held relock of a shell with NO lock yet, decided elsewhere (frame valid), says "not pinned yet", never "confirmed"', async () => {
    const client = fakeClient({
      'GET /v1/shells': { shells: [SUMMARY] },
      'GET /v1/shells/nix': NIX,
      'GET /v1/shells/:name': { name: 'web', item: { packages: ['git'], floating: false }, summary: SUMMARY },
      'POST /v1/shells/preview': { name: 'web', lock: LOCK },
      'POST /v1/shells/:name/relock': { name: 'web', lock: LOCK, held: [WAITS] },
    });
    const view = await openWith(client);
    await press(view, 'Resolve again');
    await press(view, 'Re-lock it');
    await interact(() => client.emit(frame('shells/web.yaml', 'valid')));
    await settle();
    expect(note(view)).toBe('web is not pinned yet. Press Resolve again on web, then Re-lock it.');
    expect(note(view)).not.toMatch(/confirmed/u);
    await view.unmount();
  });

  const movedFlow = async (client: Fake) => {
    const view = await openWith(client);
    await press(view, 'Resolve again');
    await press(view, 'Re-lock it');
    return view;
  };
  const MOVED = {
    'GET /v1/shells': { shells: [SUMMARY] },
    'GET /v1/shells/nix': NIX,
    'GET /v1/shells/:name': { name: 'web', item: { packages: ['git'], floating: false }, summary: SUMMARY },
    'POST /v1/shells/preview': { name: 'web', lock: LOCK },
    'POST /v1/shells/:name/relock': { name: 'web', lock: LOCK, changedFrom: HASH, held: [WAITS] },
  };

  it('a held relock of a shell that HAS a lock: the old lock is named, after Allow (valid) and after Refuse (valid) alike', async () => {
    const client = fakeClient(MOVED);
    const view = await movedFlow(client);
    expect(note(view)).toContain('web still uses its old lock.');
    await interact(() => client.emit(frame('shells/web.yaml', 'valid')));
    await settle();
    expect(note(view)).toBe('web still uses its old lock. To use a new one, press Resolve again, then Re-lock it.');
    await view.unmount();
  });

  it('a held frame, before or after the answer, never touches the note; absent ends it for its own shell only', async () => {
    const client = fakeClient(MOVED);
    const view = await movedFlow(client);
    const held = note(view);
    await interact(() => client.emit(frame('shells/web.yaml', 'held')));
    await settle();
    expect(note(view), 'a held frame of its own file leaves the note').toBe(held);
    await interact(() => client.emit(frame('shells/other.yaml', 'absent')));
    await settle();
    expect(note(view), "another shell's absent frame leaves the note").toBe(held);
    await interact(() => client.emit(frame('shells/other.yaml', 'valid')));
    await settle();
    expect(note(view), "another shell's valid frame leaves the note").toBe(held);
    await interact(() => client.emit(frame('shells/web.yaml', 'absent')));
    await settle();
    expect(view.container.querySelector('[data-testid="shells-note"]')).toBeNull();
    await view.unmount();
  });

  it('a held frame that comes BEFORE the add answer does not leave a wrong note behind', async () => {
    const answers: Record<string, unknown> = {
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
      'POST /v1/shells': { name: 'tools', lock: LOCK, held: [WAITS] },
    };
    const client = fakeClient(answers);
    const send = client.call.bind(client) as (route: string, init?: unknown) => Promise<unknown>;
    // The kernel says "held" while the add's own answer is still on its way.
    client.call = (async (route: string, init?: unknown) => {
      if (route === 'POST /v1/shells') client.emit(frame('shells/tools.yaml', 'held'));
      return send(route, init);
    }) as Fake['call'];
    const view = await openWith(client);
    await addNamed(view, 'tools');
    expect(note(view)).toContain('tools is not pinned yet.');
    expect(note(view)).toContain('A change is waiting');
    await view.unmount();
  });

  it('a frame of another plugin reads nothing; a frame of another shell leaves the note; "Added" and "Re-locked" are never touched', async () => {
    const answers: Record<string, unknown> = {
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
      'POST /v1/shells': { name: 'tools', lock: LOCK, held: [WAITS] },
    };
    const client = fakeClient(answers);
    const view = await openWith(client);
    await addNamed(view, 'tools');
    const reads = () => client.calls.filter(call => call.route === 'GET /v1/shells').length;
    const before = reads();
    await interact(() => client.emit(frame('usage.yaml', 'valid', 'usage')));
    await settle();
    expect(reads(), 'a frame of another plugin reads nothing').toBe(before);
    const held = note(view);
    await interact(() => client.emit(frame('shells/other.yaml', 'valid')));
    await settle();
    expect(reads(), 'a frame of Shells reads the list').toBe(before + 1);
    expect(note(view), "another shell's frame leaves this note").toBe(held);
    await view.unmount();

    const added = fakeClient({ ...answers, 'POST /v1/shells': { name: 'tools', lock: LOCK } });
    const second = await openWith(added);
    await addNamed(second, 'tools');
    await interact(() => added.emit(frame('shells/tools.yaml', 'valid')));
    await settle();
    expect(note(second)).toBe('Added tools.');
    await second.unmount();
  });

  it('a read from a frame leaves a half-filled add form and an error on screen alone', async () => {
    const answers: Record<string, unknown> = {
      'GET /v1/shells': { shells: [] },
      'GET /v1/shells/nix': NIX,
      'POST /v1/shells/preview': { name: 'tools', lock: LOCK },
    };
    const client = fakeClient(answers);
    const view = await openWith(client);
    const field = must(
      view.container.querySelectorAll<HTMLInputElement>('[data-testid="shells-add"] input.kt-input')[0],
      'name',
    );
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'half-typed');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // A press with nothing else filled in fails with a sentence: an error is on screen.
    await press(view, 'Resolve and look');
    expect(view.container.querySelector('[data-testid="shells-error"]')).not.toBeNull();
    await interact(() => client.emit(frame('shells/x.yaml', 'valid')));
    await settle();
    expect(view.container.querySelector('[data-testid="shells-error"]'), 'the error stays').not.toBeNull();
    expect(
      view.container.querySelectorAll<HTMLInputElement>('[data-testid="shells-add"] input.kt-input')[0]?.value,
      'the form stays',
    ).toBe('half-typed');
    await view.unmount();
  });

  it('closing the page ends the subscription', async () => {
    const client = fakeClient({ 'GET /v1/shells': { shells: [] }, 'GET /v1/shells/nix': NIX });
    const view = await openWith(client);
    expect(client.listening()).toBe(1);
    await view.unmount();
    expect(client.listening()).toBe(0);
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
