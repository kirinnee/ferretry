import { afterEach, describe, expect, it } from 'bun:test';
import {
  FERRET_ACCOUNT_SLOTS,
  MOVE_ACCOUNT_SLOT,
  type ChosenFerretAccount,
  NEW_FERRET_ACCOUNT_SLOT,
} from '@ferretry/core-ferrets/contract';
import { ARRIVING, arrived } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ComponentType, Suspense, useState } from 'react';
import half from '../../../app/index.ts';
import { RuntimesChanged } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { UsageFeedViewSchema } from '@ferretry/plugin-usage/contract';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { openBox, optionsOpen } from '../support/select-box.ts';
import { NO_OTHER_READY, NOT_KNOWN_YET } from '../../../app/lib/move-choices.ts';

/** New ferret draws its runtimes as tiles: every one at once, a radio group. */
const tilesOf = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[data-runtime-tile]'),
];
import { loginList, loginView, runtimeCatalog, runtimeView } from './support/picker.ts';

/**
 * The account picker as Ferrets' pages see it: through the slots they OFFER, drawn by the panels Runtimes CONTRIBUTES
 * to them. The panel is taken from the app half Runtimes builds, handed the props Ferrets' contract declares, and
 * answers only through those callbacks.
 */

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const READS = {
  'GET /v1/runtimes': runtimeCatalog(runtimeView({ wrapper: 'claude-a' }), runtimeView({ wrapper: 'codex-b' })),
  'GET /v1/logins': loginList(loginView('login-claude-a'), loginView('login-codex-b', 'needs_sign_in')),
};
// The window fills again two hours from now: a reset time in the past would read as a window already full again.
const feedOf = () => ({
  stale: false,
  accounts: [{ agent: 'login-claude-a', fiveHourPercent: 42, fiveHourResetAt: Date.now() + 2 * 3_600_000 }],
});
const FEED = feedOf();

/** Usage's own refusal, as the shell's client throws it, unsent, for a plugin that is off on this daemon. */
const usageOff = (): Error =>
  Object.assign(new Error('Usage is paused on this daemon (off).'), { status: 0, code: 'plugin_paused' });

const panelFor = (
  slot: string,
  routes: Record<string, unknown>,
  calls: Call[] = [],
  subscribe: unknown = () => () => undefined,
) => {
  const client = { ...scripted(routes, calls), subscribe } as unknown as PluginClient;
  const built = half.build?.({ manifest, client }) as unknown as {
    panels: Record<string, (props: unknown) => unknown>;
  };
  const id = (manifest.ui?.panels ?? []).find(panel => panel.slot === slot)?.id;
  return must(built.panels[must(id, `a panel in ${slot}`)], `the panel in ${slot}`);
};

interface Page {
  value: string;
  chosen: ChosenFerretAccount | null | undefined;
}

const props = (page: Page, extra: Record<string, unknown> = {}) => ({
  value: page.value,
  onValueChange: (next: string) => {
    page.value = next;
  },
  onChosen: (chosen: ChosenFerretAccount | null) => {
    page.chosen = chosen;
  },
  fallbackId: 'agent-fallback',
  labelId: 'agent-label',
  fallbackPlaceholder: 'runtime',
  noAccounts: <p data-none="">No runtimes</p>,
  ...extra,
});

const draw = async (panel: (props: unknown) => unknown, page: Page, extra: Record<string, unknown> = {}) => {
  const Panel = panel as unknown as ComponentType<Record<string, unknown>>;
  const element = (
    <Suspense fallback={ARRIVING}>
      <Panel {...props(page, extra)} />
    </Suspense>
  );
  const view = await mount(element);
  mounted.push(view);
  await arrived(view, 'the account panel');
  await settle();
  // The page re-renders with the draft the panel proposed, as a real page does.
  await view.render(
    <Suspense fallback={ARRIVING}>
      <Panel {...props(page, extra)} />
    </Suspense>,
  );
  await settle();
  return view;
};

describe('Ferrets’ account slots and Runtimes’ panels', () => {
  it('every slot Ferrets offers has exactly one Runtimes panel, and the half builds each', () => {
    const slots = (manifest.ui?.panels ?? []).map(panel => panel.slot as string);
    for (const slot of FERRET_ACCOUNT_SLOTS) expect(slots.filter(candidate => candidate === slot)).toHaveLength(1);
    expect(slots).toContain(NEW_FERRET_ACCOUNT_SLOT);
    expect(slots).toContain(MOVE_ACCOUNT_SLOT);
    for (const slot of FERRET_ACCOUNT_SLOTS) expect(typeof panelFor(slot, {})).toBe('function');
  });
});

describe('the new-ferret account slot, Usage on', () => {
  it('shows the tile of a runtime added while the page is open: one changed event, the real store, no reload', async () => {
    // Kirin: "after adding logins or runtimes, the UI doesn't automatically show the new runtimes".
    const changed: ((event: { runtimes: string[] }) => void)[] = [];
    const subscribe = (event: { name: string }, handler: (event: { runtimes: string[] }) => void) => {
      if (event.name === RuntimesChanged.name) changed.push(handler);
      return () => undefined;
    };
    let roster = runtimeCatalog(runtimeView({ wrapper: 'claude-a' }));
    const routes = { ...READS, 'GET /v1/runtimes': () => roster, 'GET /v1/usage': FEED };
    const page: Page = { value: '', chosen: undefined };
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, routes, [], subscribe), page);
    expect(tilesOf(view.container).map(tile => tile.dataset.runtimeTile)).toEqual(['claude-a']);

    roster = runtimeCatalog(runtimeView({ wrapper: 'claude-a' }), runtimeView({ wrapper: 'claude-new' }));
    await interact(async () => {
      for (const handler of changed) handler({ runtimes: ['claude-new'] });
    });
    await settle();
    expect(tilesOf(view.container).map(tile => tile.dataset.runtimeTile)).toEqual(['claude-a', 'claude-new']);
  });

  it('draws every runtime as a tile, with health and Usage’s quota, and fills in the first usable one', async () => {
    const calls: Call[] = [];
    const page: Page = { value: '', chosen: undefined };
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }, calls), page);
    const tiles = tilesOf(view.container);
    expect(tiles).toHaveLength(2);
    expect(view.container.querySelector('[role="combobox"]'), 'no closed box on New ferret').toBeNull();
    const claude = must(
      tiles.find(tile => tile.dataset.runtimeTile === 'claude-a'),
      'claude',
    );
    expect(claude.textContent).toContain('Claude Code');
    expect(claude.textContent).toContain('58% left');
    // The card always says when it is full again.
    expect(claude.textContent).toContain('refills in 2 h');
    const codex = must(
      tiles.find(tile => tile.dataset.runtimeTile === 'codex-b'),
      'codex',
    );
    expect(codex.textContent).toContain('Codex');
    expect(codex.textContent).toContain('Needs sign-in');
    expect(codex.textContent).toContain('Not read yet');
    expect(codex.textContent, 'nothing measured says nothing').not.toContain('No usage data');
    expect(calls.map(call => call.route)).toContain('GET /v1/usage');
    expect(page.value).toBe('claude-a');
  });

  it('proposes a choice through the callbacks, and names it in Ferrets’ words rather than the picker’s record', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }), page);
    expect(page.chosen?.wrapper).toBe('claude-a');
    expect(page.chosen?.kind).toBe('claude-code');
    expect(Object.keys(page.chosen ?? {}).sort()).toEqual(['defaultModel', 'displayName', 'kind', 'models', 'wrapper']);
    await interact(() =>
      must(view.container.querySelector<HTMLElement>('[data-runtime-tile="codex-b"]'), 'codex').click(),
    );
    expect(page.value).toBe('codex-b');
  });

  it('carries each model’s fast-mode flag to the page: false stays false, true stays true, absent stays absent', async () => {
    const choice = { efforts: [], available: true } as const;
    const catalog = runtimeCatalog(
      runtimeView({
        wrapper: 'claude-a',
        models: {
          catalog: {
            id: 'claude',
            label: 'Claude',
            origin: 'built-in',
            customIds: false,
            docs: 'docs/model-catalog.md',
          },
          choices: [
            { ...choice, id: 'with-fast', label: 'With fast', fast: true },
            { ...choice, id: 'no-fast', label: 'No fast', fast: false },
            { ...choice, id: 'unknown-fast', label: 'Unknown fast' },
          ],
        },
      }),
    );
    const page: Page = { value: 'claude-a', chosen: undefined };
    await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/runtimes': catalog }), page);
    const models = must(page.chosen, 'a chosen account').models;
    expect(models.find(model => model.id === 'with-fast')?.fast).toBe(true);
    expect(models.find(model => model.id === 'no-fast')?.fast).toBe(false);
    const unknown = must(
      models.find(model => model.id === 'unknown-fast'),
      'the model with no fast flag',
    );
    expect('fast' in unknown).toBe(false);
  });

  it('a launch hint the page passes is used when that runtime is offered and usable', async () => {
    const page: Page = { value: '', chosen: undefined };
    await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }), page, { preferred: 'codex-b' });
    expect(page.value).toBe('codex-b');
  });

  it('draws the page’s own sentence when the machine has no runtime, and a typed fallback when the roster cannot be read', async () => {
    const none = await draw(
      panelFor(NEW_FERRET_ACCOUNT_SLOT, { 'GET /v1/runtimes': runtimeCatalog(), 'GET /v1/logins': loginList() }),
      { value: '', chosen: undefined },
    );
    expect(none.container.querySelector('[data-none]')).not.toBeNull();
    const broken = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, {}), { value: '', chosen: undefined });
    expect(broken.container.querySelector('input#agent-fallback')).not.toBeNull();
    expect(broken.container.querySelector('[role="alert"]')?.textContent).toContain('Type a runtime name instead');
  });

  it('draws pickable tiles after 3 seconds when Usage never answers: quota is optional', async () => {
    const real = { set: globalThis.setTimeout };
    const waiting: (() => void)[] = [];
    globalThis.setTimeout = ((callback: () => void, delay?: number, ...rest: unknown[]) => {
      if (delay !== 3_000) return (real.set as (...args: unknown[]) => unknown)(callback, delay, ...rest);
      waiting.push(callback);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    try {
      const page: Page = { value: '', chosen: undefined };
      const view = await draw(
        panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': () => new Promise(() => undefined) }),
        page,
      );
      expect(tilesOf(view.container), 'while the first read is on its way nothing is drawn from nothing').toHaveLength(
        0,
      );
      expect(page.value).toBe('');
      expect(waiting).toHaveLength(1);
      await interact(async () => waiting[0]?.());
      await settle();
      expect(tilesOf(view.container)).toHaveLength(2);
      expect(page.value, 'and the first runtime is chosen').toBe('claude-a');
      await interact(() =>
        must(view.container.querySelector<HTMLElement>('[data-runtime-tile="codex-b"]'), 'codex').click(),
      );
      expect(page.value).toBe('codex-b');
    } finally {
      globalThis.setTimeout = real.set;
    }
  });

  it('offers no health check on this page: starting a ferret asks nothing of the host beyond the stored verdicts', async () => {
    const calls: Call[] = [];
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }, calls), {
      value: '',
      chosen: undefined,
    });
    expect(view.container.querySelector('[data-picker-health]')).toBeNull();
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
  });

  it('offers none after a conversation is picked either: that names a harness here too, and "Check now" stays on Move', async () => {
    const calls: Call[] = [];
    const view = await draw(
      panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }, calls),
      { value: '', chosen: undefined },
      { harness: 'codex' },
    );
    // The picked conversation limits the offer to its harness, and nothing else changes.
    expect(tilesOf(view.container).map(tile => tile.dataset.runtimeTile)).toEqual(['codex-b']);
    expect(view.container.querySelector('[data-picker-health]')).toBeNull();
    expect(
      Array.from(view.container.querySelectorAll('button')).some(button => button.textContent?.includes('Check now')),
    ).toBe(false);
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
  });

  it('draws nothing for props that are not the slot’s, rather than a half-wired picker', async () => {
    const Panel = panelFor(NEW_FERRET_ACCOUNT_SLOT, READS) as unknown as ComponentType<Record<string, unknown>>;
    const view = await mount(
      <Suspense fallback={ARRIVING}>
        <Panel subject="f1" />
      </Suspense>,
    );
    mounted.push(view);
    await arrived(view, 'the account panel');
    await settle();
    expect(view.container.querySelector('[data-runtime-select]')).toBeNull();
  });
});

describe('the new-ferret account slot, Usage off', () => {
  it('draws the picker without quota and without a complaint when Usage is off on the daemon', async () => {
    const page: Page = { value: '', chosen: undefined };
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': usageOff() }), page);
    expect(tilesOf(view.container)).toHaveLength(2);
    expect(view.container.textContent).not.toContain('%');
    expect(view.container.querySelector('[data-picker-advisory]')).toBeNull();
    expect(tilesOf(view.container).some(tile => tile.textContent?.includes('Needs sign-in'))).toBe(true);
    expect(page.value).toBe('claude-a');
  });

  it('says quota is missing, and keeps the picker, when Usage is on and its read fails', async () => {
    const view = await draw(
      panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': new Error('the feed is warming up') }),
      { value: '', chosen: undefined },
    );
    expect(tilesOf(view.container)).toHaveLength(2);
    expect(view.container.textContent).not.toContain('%');
    expect(view.container.querySelector('[data-picker-advisory]')?.textContent).toContain(
      'Quota could not be read (the feed is warming up).',
    );
  });

  it('treats an answer that is not a usage feed as a failed read, not as zero quota', async () => {
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': { nope: true } }), {
      value: '',
      chosen: undefined,
    });
    expect(view.container.querySelector('[data-runtime-quota]')).toBeNull();
    expect(view.container.querySelector('[data-picker-advisory]')?.textContent).toContain('not a usage feed');
  });
});

describe('the move account slot', () => {
  it('offers only the runtimes of the harness the ferret is on, with Usage’s quota', async () => {
    const view = await draw(
      panelFor(MOVE_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }),
      { value: '', chosen: undefined },
      { harness: 'claude-code' },
    );
    await openBox(view.container);
    expect(optionsOpen().map(option => option.querySelector('[data-label]')?.textContent)).toEqual([
      'Claude (Claude Code)',
    ]);
    expect(optionsOpen()[0]?.textContent).toContain('5h 42%');
  });

  it('checks the logins again only when the owner presses Check now, then shows the new verdict', async () => {
    const calls: Call[] = [];
    const routes = {
      ...READS,
      'GET /v1/usage': usageOff(),
      'POST /v1/logins/login-codex-b/check': loginView('login-codex-b', 'ready'),
    };
    const view = await draw(
      panelFor(MOVE_ACCOUNT_SLOT, routes, calls),
      { value: '', chosen: undefined },
      { harness: 'codex' },
    );
    expect(calls.some(call => call.route.startsWith('POST'))).toBe(false);
    await openBox(view.container);
    expect(optionsOpen()[0]?.textContent).toContain('needs sign-in');
    await openBox(view.container); // close
    const button = must(view.container.querySelector('[data-picker-health] button'), 'Check now');
    await interact(() => (button as HTMLButtonElement).click());
    await settle();
    expect(calls.filter(call => call.route.startsWith('POST')).map(call => call.params?.loginId)).toContain(
      'login-codex-b',
    );
    await openBox(view.container);
    expect(optionsOpen()[0]?.textContent).not.toContain('needs sign-in');
  });

  it('tells the page which runtimes of that harness can run, once the roster is read, and says nothing if the page did not ask', async () => {
    const told: (readonly string[] | null)[] = [];
    await draw(
      panelFor(MOVE_ACCOUNT_SLOT, READS),
      { value: '', chosen: undefined },
      { harness: 'claude-code', onOffered: (wrappers: readonly string[] | null) => told.push(wrappers) },
    );
    expect(told.at(-1)).toEqual(['claude-a']);
    expect(told.filter(wrappers => wrappers?.length === 1)).toHaveLength(1);
    const quiet = await draw(
      panelFor(MOVE_ACCOUNT_SLOT, READS),
      { value: '', chosen: undefined },
      { harness: 'codex' },
    );
    await openBox(quiet.container);
    expect(optionsOpen()).toHaveLength(1);
  });

  it('does not tell a page the cached roster is the answer while a changed roster is still being read', async () => {
    // The panel's store belongs to the app half and outlives a mount, so a later mount finds the last catalog in it.
    const changed: ((event: { runtimes: string[] }) => void)[] = [];
    const subscribe = (event: { name: string }, handler: (event: { runtimes: string[] }) => void) => {
      if (event.name === RuntimesChanged.name) changed.push(handler);
      return () => undefined;
    };
    let reads = 0;
    let resolveRoster: (answer: unknown) => void = () => undefined;
    const routes = {
      ...READS,
      'GET /v1/runtimes': () =>
        ++reads === 1
          ? runtimeCatalog(runtimeView({ wrapper: 'claude-a' }))
          : new Promise(resolve => {
              resolveRoster = resolve;
            }),
    };
    const panel = panelFor(MOVE_ACCOUNT_SLOT, routes, [], subscribe);
    await draw(panel, { value: '', chosen: undefined }, { harness: 'claude-code' });
    expect(reads).toBe(1);
    await interact(async () => {
      for (const handler of changed) handler({ runtimes: ['claude-b'] });
    });
    await settle();
    expect(reads).toBe(2);

    const told: (readonly string[] | null)[] = [];
    await draw(
      panel,
      { value: '', chosen: undefined },
      { harness: 'claude-code', onOffered: (wrappers: readonly string[] | null) => told.push(wrappers) },
    );
    expect(told.filter(wrappers => wrappers !== null)).toEqual([]);
    expect(told.at(-1)).toBeNull();

    resolveRoster(runtimeCatalog(runtimeView({ wrapper: 'claude-a' }), runtimeView({ wrapper: 'claude-b' })));
    await settle();
    expect(told.at(-1)).toEqual(['claude-a', 'claude-b']);
  });

  it('draws nothing without the harness the move page owes it', async () => {
    const Panel = panelFor(MOVE_ACCOUNT_SLOT, READS) as unknown as ComponentType<Record<string, unknown>>;
    const view = await mount(
      <Suspense fallback={ARRIVING}>
        <Panel {...props({ value: '', chosen: undefined })} />
      </Suspense>,
    );
    mounted.push(view);
    await arrived(view, 'the account panel');
    await settle();
    expect(view.container.querySelector('[data-runtime-select]')).toBeNull();
  });
});

describe('the move account slot opens on another login', () => {
  const claude = (name: string) => runtimeView({ wrapper: name });
  const feed = {
    stale: false,
    accounts: [
      { agent: 'login-claude-a', fiveHourPercent: 42, fiveHourResetAt: Date.now() + 2 * 3_600_000 },
      { agent: 'login-claude-b', fiveHourPercent: 10, fiveHourResetAt: Date.now() + 2 * 3_600_000 },
      { agent: 'login-claude-c', fiveHourPercent: 1, fiveHourResetAt: Date.now() + 2 * 3_600_000 },
    ],
  };
  const routes = (third: 'ready' | 'needs_sign_in', secondReady = true) => ({
    'GET /v1/runtimes': runtimeCatalog(claude('claude-a'), claude('claude-b'), claude('claude-c')),
    'GET /v1/logins': loginList(
      loginView('login-claude-a'),
      loginView('login-claude-b', secondReady ? 'ready' : 'needs_sign_in'),
      loginView('login-claude-c', third),
    ),
    'GET /v1/usage': feed,
  });

  it('chooses the ready login with the most room, says what is left in one line and offers no health check', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, routes('ready')), page, { harness: 'claude-code' });
    expect(page.value).toBe('claude-c');
    expect(view.container.querySelector('[data-runtime-left]')?.textContent).toMatch(/^\d+% left/u);
    expect(view.container.querySelector('[data-picker-health]')).toBeNull();
    expect(view.container.textContent).not.toMatch(/Check now|inference quota|sign-in on this machine/u);
  });

  it('never chooses a login that needs a person: with none ready nothing is chosen and one line says so', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, routes('needs_sign_in', false)), page, {
      harness: 'claude-code',
    });
    expect(page.value).not.toBe('claude-b');
    expect(page.value).not.toBe('claude-c');
    expect(view.container.querySelector('[data-runtime-none-ready]')?.textContent).toBe(NO_OTHER_READY);
  });

  it('says what is not known, and never that none is ready, when the numbers cannot be read', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, { ...routes('ready'), 'GET /v1/usage': usageOff() }), page, {
      harness: 'claude-code',
    });
    expect(view.container.querySelector('[data-runtime-none-ready]')?.textContent).toBe(NOT_KNOWN_YET);
    expect(view.container.textContent).not.toContain(NO_OTHER_READY);
    expect(page.value).not.toBe('claude-b');
    expect(page.value).not.toBe('claude-c');
  });

  it('empties the box, and takes nothing else, when the login the person chose is no longer offered', async () => {
    let roster = runtimeCatalog(claude('claude-a'), claude('claude-b'), claude('claude-c'));
    const changed: ((event: { runtimes: string[] }) => void)[] = [];
    const subscribe = (event: { name: string }, handler: (event: { runtimes: string[] }) => void) => {
      if (event.name === RuntimesChanged.name) changed.push(handler);
      return () => undefined;
    };
    const page: Page = { value: 'claude-a', chosen: undefined };
    const panel = panelFor(MOVE_ACCOUNT_SLOT, { ...routes('ready'), 'GET /v1/runtimes': () => roster }, [], subscribe);
    const view = await draw(panel, page, { harness: 'claude-code' });
    await openBox(view.container);
    const other = must(
      optionsOpen().find(option => /^Claude 2/u.test(option.textContent ?? '')),
      'the second login',
    );
    await interact(() => (other as HTMLElement).click());
    await settle();
    expect(page.value).toBe('claude-b');

    roster = runtimeCatalog(claude('claude-a'), claude('claude-c'));
    await interact(async () => {
      for (const handler of changed) handler({ runtimes: ['claude-b'] });
    });
    await settle();
    const Panel = panel as unknown as ComponentType<Record<string, unknown>>;
    await view.render(
      <Suspense fallback={ARRIVING}>
        <Panel {...props(page, { harness: 'claude-code' })} />
      </Suspense>,
    );
    await settle();
    expect(page.value).toBe('');
  });

  it('starts again from the login of a second ferret on the same page', async () => {
    const first: Page = { value: 'claude-a', chosen: undefined };
    const panel = panelFor(MOVE_ACCOUNT_SLOT, routes('ready'));
    const view = await draw(panel, first, { harness: 'claude-code', subject: 'ferret-1' });
    const second: Page = { value: 'claude-b', chosen: undefined };
    const Panel = panel as unknown as ComponentType<Record<string, unknown>>;
    await view.render(
      <Suspense fallback={ARRIVING}>
        <Panel {...props(second, { harness: 'claude-code', subject: 'ferret-2' })} />
      </Suspense>,
    );
    await settle();
    await openBox(view.container);
    const rows = optionsOpen().map(option => option.textContent ?? '');
    expect(rows.at(-1)).toMatch(/^Claude 2/u);
    expect(rows.at(-1)).toContain('now');
  });

  it('lists the login with the most room first and the ferret’s own last, marked "now"', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, routes('ready')), page, { harness: 'claude-code' });
    await openBox(view.container);
    const rows = optionsOpen().map(option => option.textContent ?? '');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^Claude 3/u);
    expect(rows[2]).toMatch(/^Claude \(/u);
    expect(rows[2]).toContain('now');
  });

  it('keeps the login the person picked when the page draws again', async () => {
    const page: Page = { value: 'claude-a', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, routes('ready')), page, { harness: 'claude-code' });
    await openBox(view.container);
    const other = must(
      optionsOpen().find(option => /^Claude 2/u.test(option.textContent ?? '')),
      'the second login',
    );
    await interact(() => (other as HTMLElement).click());
    await settle();
    expect(page.value).toBe('claude-b');
    await settle();
    expect(page.value).toBe('claude-b');
  });
});

describe('the move account slot on a page that keeps the chosen account in state', () => {
  it('settles: the choice is proposed once for a runtime, not again on every re-render the proposal causes', async () => {
    // Arrange: the move screen's shape — state set from onChosen with a fresh object, props rebuilt on every render.
    const Panel = panelFor(MOVE_ACCOUNT_SLOT, { ...READS, 'GET /v1/usage': FEED }) as unknown as ComponentType<
      Record<string, unknown>
    >;
    let renders = 0;
    let proposals = 0;
    function Page() {
      const [value, setValue] = useState('claude-a');
      const [, setChosen] = useState<ChosenFerretAccount | null>(null);
      renders += 1;
      return (
        <Suspense fallback={ARRIVING}>
          <Panel
            fallbackId="agent-fallback"
            fallbackPlaceholder="runtime"
            harness="claude-code"
            labelId="agent-label"
            noAccounts={<p />}
            onChosen={(chosen: ChosenFerretAccount | null) => {
              proposals += 1;
              setChosen(chosen);
            }}
            onValueChange={setValue}
            value={value}
          />
        </Suspense>
      );
    }

    // Act: a render loop throws React's "maximum update depth" out of the act scope
    const view = await mount(<Page />);
    mounted.push(view);
    await arrived(view, 'the account panel');
    await settle();

    // Assert
    expect(proposals).toBeGreaterThan(0);
    expect(proposals).toBeLessThan(6);
    expect(renders).toBeLessThan(20);
  });
});

/**
 * THE REAL WIRE SHAPE: the usage feed names each row by the LOGIN it measures (`UsageFeedViewSchema`), and a runtime has its own
 * name and a login with another one, as on a real machine. Quota must reach the runtime through its login and nothing else.
 */
describe('quota reaches a runtime through its login', () => {
  const HOUR = 3_600_000;
  const login = (id: string) => ({ id, store: 'host' as const, status: 'ready' as const });
  const machine = {
    'GET /v1/runtimes': runtimeCatalog(
      runtimeView({ wrapper: 'claude-default', credential: login('claude-work') }),
      runtimeView({ wrapper: 'claude-review', credential: login('claude-work') }),
      runtimeView({ wrapper: 'codex-default', credential: login('codex-you') }),
      // A runtime named like somebody else's login: its quota is its OWN login's, never the one that shares its name.
      runtimeView({ wrapper: 'codex-you', credential: login('codex-other') }),
    ),
    'GET /v1/logins': loginList(loginView('claude-work'), loginView('codex-you'), loginView('codex-other')),
  };
  const feed = (accounts: unknown[]) =>
    UsageFeedViewSchema.parse({ stale: false, at: new Date(Date.now()).toISOString(), accounts });
  const tile = (container: HTMLElement, wrapper: string): HTMLButtonElement =>
    must(container.querySelector<HTMLButtonElement>(`[data-runtime-tile="${wrapper}"]`), wrapper);

  it('folds both runtimes of a login that is out of quota, and shows another login’s figures on its own runtime', async () => {
    const usage = feed([
      { agent: 'claude-work', atLimit: true, retryAt: Date.now() + 3 * HOUR },
      { agent: 'codex-you', fiveHourPercent: 10, weeklyPercent: 20 },
    ]);
    const page: Page = { value: '', chosen: undefined };
    const view = await draw(panelFor(NEW_FERRET_ACCOUNT_SLOT, { ...machine, 'GET /v1/usage': usage }), page);
    // Out of quota when the page opened: no tile, the one line that says "2 out of quota", and the reason of each when opened.
    expect(view.container.querySelector('[data-runtime-tile="claude-default"]')).toBeNull();
    expect(view.container.querySelector('[data-runtime-tile="claude-review"]')).toBeNull();
    const fold = must(view.container.querySelector<HTMLElement>('[data-fold="runtimes-blocked"]'), 'the fold');
    expect(fold.querySelector('[data-fold-toggle]')?.textContent).toContain('2 out of quota');
    await interact(() => must(fold.querySelector<HTMLElement>('[data-fold-toggle]'), 'its button').click());
    for (const wrapper of ['claude-default', 'claude-review']) {
      expect(fold.querySelector(`[data-runtime-blocked="${wrapper}"]`)?.textContent, wrapper).toContain(
        'Out of quota until',
      );
    }
    // codex-default is on login codex-you: it shows that login's figures, as what is LEFT.
    expect(tile(view.container, 'codex-default').disabled).toBe(false);
    // One number: the week leaves 80 and the five hours 90, so the tighter one (80) is the one said; it no longer names the window.
    expect(tile(view.container, 'codex-default').textContent).toContain('80% left');
    expect(tile(view.container, 'codex-default').textContent).not.toContain('90%');
    // The runtime that is only NAMED codex-you is on login codex-other, which has no row: no quota words, still pickable.
    expect(tile(view.container, 'codex-you').disabled).toBe(false);
    expect(tile(view.container, 'codex-you').textContent).not.toContain('%');
    expect(page.value, 'the first runtime that can start is chosen').toBe('codex-default');
  });

  it('blocks nothing on Move: a runtime at its limit is shown with its quota and can still be picked', async () => {
    const usage = feed([{ agent: 'claude-work', atLimit: true, retryAt: Date.now() + 3 * HOUR, fiveHourPercent: 100 }]);
    const page: Page = { value: '', chosen: undefined };
    const view = await draw(panelFor(MOVE_ACCOUNT_SLOT, { ...machine, 'GET /v1/usage': usage }), page, {
      harness: 'claude-code',
    });
    await openBox(view.container);
    const rows = optionsOpen();
    expect(rows).toHaveLength(2);
    expect(
      rows.some(row => row.getAttribute('aria-disabled') === 'true'),
      'nothing is greyed by quota on Move',
    ).toBe(false);
    expect(
      rows.some(row => row.textContent?.includes('5h 100%')),
      'Move now shows quota',
    ).toBe(true);
    await interact(() =>
      must(
        rows.find(row => row.textContent?.includes('5h 100%')),
        'the row at its limit',
      ).click(),
    );
    expect(page.value).toBe('claude-default');
  });
});
