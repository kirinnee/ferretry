import { afterEach, describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { useState } from 'react';
import { type ChosenRuntime, RuntimeSelect } from '../../../app/components/runtime-select.tsx';
import { AccountPickerStore } from '../../../app/lib/account-picker-store.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { healthMap, pickerAccount, pickerHealth } from './support/picker.ts';

/**
 * The runtimes of New ferret as tiles: every one on the page, a radio group, the unusable ones greyed with only their reason.
 * Drawn through `RuntimeSelect` with `tiles`, over a roster and Usage rows the test controls.
 */

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const HOUR = 3_600_000;
const client = { subscribe: () => () => undefined } as unknown as Pick<PluginClient, 'subscribe'>;

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
};

const storeOf = (...accounts: Parameters<typeof pickerAccount>[0][]) =>
  new AccountPickerStore({
    catalog: async () => ({ accounts: accounts.map(account => pickerAccount(account)) }),
    health: async () => ({
      health: healthMap(pickerHealth('login-claude-a'), pickerHealth('login-claude-b'), pickerHealth('login-codex-c')),
      error: null,
    }),
    checkHealth: async () => ({ health: new Map(), error: null }),
  });

interface Seen {
  value: string;
  chosen: ChosenRuntime | null | undefined;
  offered: readonly string[] | null | undefined;
}

/** The page's side of the slot: it keeps the draft's runtime in state and hears what the picker chose and offered. */
function Host({
  store,
  usage,
  usageAt = NOW - 60_000,
  usageSettled = true,
  harness,
  preferred,
  settledTold,
  now = NOW,
  seen,
  start = '',
  noAccounts,
}: {
  readonly store: AccountPickerStore;
  readonly usage: readonly UsageAccountView[];
  /** When the rows were collected; a minute ago unless the test says otherwise. */
  readonly usageAt?: number | null;
  readonly now?: number;
  /** Whether the first usage read has finished. */
  readonly usageSettled?: boolean;
  /** Narrow the offer to one harness (a conversation picked on New ferret). */
  readonly harness?: 'claude-code' | 'codex';
  /** The runtime a Launch button named (`?agent=`). */
  readonly preferred?: string;
  /** Told when the picker says its first read is over. */
  readonly settledTold?: () => void;
  readonly seen: Seen;
  readonly start?: string;
  readonly noAccounts?: boolean;
}) {
  const [value, setValue] = useState(start);
  seen.value = value;
  return (
    <>
      <span id="the-label">Runtime</span>
      <RuntimeSelect
        client={client}
        fallbackId="rt"
        fallbackPlaceholder="runtime"
        labelId="the-label"
        noAccounts={noAccounts === true ? <p data-none="">No runtime on this machine can run ferrets yet.</p> : null}
        now={now}
        onChosen={chosen => {
          seen.chosen = chosen;
        }}
        onOffered={wrappers => {
          seen.offered = wrappers;
        }}
        onValueChange={setValue}
        store={store}
        tiles
        usage={usage}
        usageAt={usageAt}
        usageSettled={usageSettled}
        usageError={null}
        {...(harness === undefined ? {} : { harness })}
        {...(preferred === undefined ? {} : { preferred })}
        {...(settledTold === undefined ? {} : { onSettled: settledTold })}
        value={value}
      />
    </>
  );
}

interface DrawExtra {
  preferred?: string;
  usageSettled?: boolean;
  settledTold?: () => void;
  start?: string;
  noAccounts?: boolean;
  usageAt?: number | null;
}

const draw = async (store: AccountPickerStore, usage: readonly UsageAccountView[] = [], extra: DrawExtra = {}) => {
  const seen: Seen = { value: '', chosen: undefined, offered: undefined };
  const view = await mount(<Host seen={seen} store={store} usage={usage} {...extra} />);
  mounted.push(view);
  await settle();
  const again = async (
    next: readonly UsageAccountView[],
    over: {
      now?: number;
      usageAt?: number | null;
      usageSettled?: boolean;
      harness?: 'claude-code' | 'codex';
      preferred?: string;
    } = {},
  ) => {
    await view.render(<Host seen={seen} store={store} usage={next} {...extra} {...over} />);
    await settle();
  };
  return { view, seen, again };
};

const tiles = (view: Mounted): HTMLButtonElement[] => [
  ...view.container.querySelectorAll<HTMLButtonElement>('[data-runtime-tile]'),
];
const tile = (view: Mounted, wrapper: string): HTMLButtonElement =>
  must(
    tiles(view).find(candidate => candidate.dataset.runtimeTile === wrapper),
    `the ${wrapper} tile`,
  );
/** The fold of the runtimes that cannot be chosen: its title, and (once opened) its lines by wrapper. */
const blockedFold = (view: Mounted): HTMLElement | null =>
  view.container.querySelector<HTMLElement>('[data-fold="runtimes-blocked"]');
const openBlocked = async (view: Mounted): Promise<Record<string, string>> => {
  const toggle = must(blockedFold(view)?.querySelector<HTMLElement>('[data-fold-toggle]'), 'the fold’s button');
  if (toggle.getAttribute('aria-expanded') !== 'true') await interact(() => toggle.click());
  return Object.fromEntries(
    [...view.container.querySelectorAll<HTMLElement>('[data-fold="runtimes-blocked"] [data-runtime-blocked]')].map(
      line => [line.dataset.runtimeBlocked ?? '', line.textContent ?? ''],
    ),
  );
};
const key = async (target: HTMLElement, name: string): Promise<void> =>
  interact(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));

const ROSTER = [
  { wrapper: 'claude-a', displayName: 'Claude A' },
  { wrapper: 'claude-b', displayName: 'Claude B', available: false, unavailableReason: 'Claude is not installed' },
  { wrapper: 'codex-c', displayName: 'Codex C' },
  { wrapper: 'claude-d', displayName: 'Claude D', credentialId: 'login-claude-d' },
] as const;

const USED: UsageAccountView[] = [
  { agent: 'login-claude-a', fiveHourPercent: 90 },
  { agent: 'login-codex-c', fiveHourPercent: 10, weeklyPercent: 20 },
];

describe('the runtime tiles', () => {
  it('draw every runtime that can start in one labelled radio group, the first prefilled, and fold the one that cannot', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER));
    const group = must(view.container.querySelector('[role="radiogroup"]'), 'the group');
    expect(group.getAttribute('aria-labelledby')).toBe('the-label');
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['claude-a', 'codex-c', 'claude-d']);
    expect(tiles(view).every(candidate => candidate.getAttribute('role') === 'radio')).toBe(true);
    // The one that cannot start is not a tile: it is the one line under them, and says why when opened.
    expect(blockedFold(view)?.querySelector('[data-fold-toggle]')?.textContent).toContain('1 needs setup');
    expect(await openBlocked(view)).toEqual({ 'claude-b': 'Claude is not installed' });
    expect(view.container.querySelector('select, [role="combobox"]'), 'no closed box').toBeNull();
    expect(seen.value, 'the first usable runtime in the daemon’s order').toBe('claude-a');
    expect(tile(view, 'claude-a').getAttribute('aria-checked')).toBe('true');
    expect(seen.chosen?.account.wrapper).toBe('claude-a');
  });

  it('fold a runtime that cannot be chosen with only its reason, and count what needs setup apart from what is out of quota', async () => {
    const usage: UsageAccountView[] = [
      { agent: 'login-claude-b', fiveHourPercent: 10 },
      { agent: 'login-codex-c', authOk: false },
      { agent: 'login-claude-d', atLimit: true, retryAt: NOW + 3 * HOUR },
    ];
    const { view } = await draw(storeOf(...ROSTER), usage);
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['claude-a']);
    expect(blockedFold(view)?.querySelector('[data-fold-toggle]')?.textContent).toContain(
      '2 need setup, 1 out of quota',
    );
    const reasons = await openBlocked(view);
    expect(reasons['claude-b']).toBe('Claude is not installed');
    expect(reasons['codex-c']).toBe('Not signed in.');
    expect(reasons['claude-d']).toStartWith('Out of quota until ');
    const text = blockedFold(view)?.textContent ?? '';
    expect(text).not.toContain('ready');
    expect(text).not.toContain('%');
    expect(tile(view, 'claude-a').disabled).toBe(false);
  });

  it('say what is left on a runtime’s login, and never "at limit" on one that can be chosen', async () => {
    const { view } = await draw(storeOf(...ROSTER), [
      { agent: 'login-claude-a', fiveHourPercent: 0, weeklyPercent: 0 },
      { agent: 'login-codex-c', atLimit: true, retryAt: NOW - HOUR, fiveHourPercent: 100 },
    ]);
    // ONE number: the tighter window (the week when the two are level).
    expect(tile(view, 'claude-a').textContent).toContain('100% left');
    expect(tile(view, 'claude-a').textContent).not.toContain('used');
    expect(tile(view, 'codex-c').textContent).toContain('0% left');
    expect(tile(view, 'codex-c').disabled, 'a limit that already lifted holds nobody back').toBe(false);
    expect(tile(view, 'codex-c').textContent).not.toContain('at limit');
  });

  it('say what is left as the tighter window only, with when it is full again only once a quarter or less is left', async () => {
    const { view } = await draw(storeOf(...ROSTER), [
      { agent: 'login-claude-a', fiveHourPercent: 40, fiveHourResetAt: NOW + HOUR, weeklyPercent: 10 },
      { agent: 'login-codex-c', fiveHourPercent: 10, weeklyPercent: 90, weeklyResetAt: NOW + 3 * 24 * HOUR },
      { agent: 'login-claude-d', fiveHourPercent: 80, fiveHourResetAt: NOW + HOUR },
    ]);
    // The five hours leave 60 and the week 90: one number, the tighter 60. (The window's name and the refill time are not on a tile any more.)
    expect(tile(view, 'claude-a').textContent).toContain('60% left');
    expect(tile(view, 'claude-a').textContent).not.toContain('90% left');
    // The week is the tighter one here, and a quarter or less is left, so it says when it is full again.
    expect(tile(view, 'codex-c').textContent).toContain('10% left');
    expect(tile(view, 'claude-d').textContent).toContain('20% left');
  });

  it('leave the choice alone for a key that is not an arrow, Home or End', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER), USED);
    const before = seen.value;
    await key(tile(view, before), 'a');
    await key(tile(view, before), 'Tab');
    expect(seen.value).toBe(before);
  });

  it('keep one Tab stop, and step over the greyed ones with the arrows, Home and End, wrapping at both ends', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER));
    expect(
      tiles(view)
        .filter(candidate => candidate.tabIndex === 0)
        .map(candidate => candidate.dataset.runtimeTile),
    ).toEqual(['claude-a']);
    const first = tile(view, 'claude-a');
    first.focus();
    await key(first, 'ArrowRight');
    expect(seen.value).toBe('codex-c');
    expect(document.activeElement).toBe(tile(view, 'codex-c'));
    await key(tile(view, 'codex-c'), 'ArrowDown');
    expect(seen.value).toBe('claude-d');
    // The greyed Claude B is never landed on: past the last usable one it wraps to the first.
    await key(tile(view, 'claude-d'), 'ArrowRight');
    expect(seen.value).toBe('claude-a');
    await key(tile(view, 'claude-a'), 'ArrowLeft');
    expect(seen.value).toBe('claude-d');
    await key(tile(view, 'claude-d'), 'Home');
    expect(seen.value).toBe('claude-a');
    await key(tile(view, 'claude-a'), 'End');
    expect(seen.value).toBe('claude-d');
    expect(
      tiles(view)
        .filter(candidate => candidate.tabIndex === 0)
        .map(candidate => candidate.dataset.runtimeTile),
    ).toEqual(['claude-d']);
    await interact(() => tile(view, 'codex-c').click());
    expect(seen.value).toBe('codex-c');
  });

  it('fold every runtime and say each reason when none can be chosen, choose nothing, and tell the page nothing can run', async () => {
    const { view, seen } = await draw(
      storeOf(
        {
          wrapper: 'claude-a',
          displayName: 'Claude A',
          available: false,
          unavailableReason: 'Claude is not installed',
        },
        { wrapper: 'codex-c', displayName: 'Codex C' },
      ),
      [{ agent: 'login-codex-c', authOk: false }],
    );
    expect(tiles(view), 'nothing is a tile').toHaveLength(0);
    expect(Object.keys(await openBlocked(view))).toEqual(['claude-a', 'codex-c']);
    expect(view.container.textContent).toContain('Claude is not installed');
    expect(view.container.textContent).toContain('Not signed in.');
    expect(seen.value, 'nothing is chosen').toBe('');
    expect(seen.chosen).toBeNull();
    expect(seen.offered).toEqual([]);
    expect(tiles(view).filter(candidate => candidate.tabIndex === 0)).toHaveLength(0);
  });

  it('say there is no runtime, in the page’s own words, when the machine has none', async () => {
    const { view } = await draw(storeOf(), [], { noAccounts: true });
    expect(view.container.querySelector('[data-none]')).not.toBeNull();
    expect(view.container.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it('grey a runtime nobody picked (the page’s own start) that runs out in place, and move to one that can start', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), [], { start: 'codex-c' });
    expect(seen.value).toBe('codex-c');
    expect(seen.chosen?.account.wrapper).toBe('codex-c');
    const before = tiles(view).map(candidate => candidate.dataset.runtimeTile);

    await again([{ agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }]);

    expect(
      tiles(view).map(candidate => candidate.dataset.runtimeTile),
      'nothing moved',
    ).toEqual(before);
    expect(tile(view, 'codex-c').disabled).toBe(true);
    expect(tile(view, 'codex-c').querySelector('[data-runtime-blocked]')?.textContent).toStartWith(
      'Out of quota until ',
    );
    // A choice nobody made is filled in again, so a start never names a runtime drawn as blocked.
    expect(seen.value).toBe('claude-a');
    expect(seen.chosen?.account.wrapper).toBe('claude-a');
    expect(tile(view, 'codex-c').getAttribute('aria-checked')).toBe('false');
  });

  it('leave the choice empty, not on a blocked runtime, when the last usable one runs out', async () => {
    const { seen, again } = await draw(storeOf({ wrapper: 'claude-a', displayName: 'Claude A' }), []);
    expect(seen.value).toBe('claude-a');
    await again([{ agent: 'login-claude-a', authOk: false }]);
    expect(seen.value).toBe('');
    expect(seen.chosen).toBeNull();
    expect(seen.offered).toEqual([]);
  });

  it('say each folded line as "<name> (<harness>)" and link to Settings, where what is missing is fixed', async () => {
    window.history.pushState({}, '', '/d/box/new');
    try {
      const { view } = await draw(
        storeOf(
          { wrapper: 'claude-a', displayName: 'Claude A' },
          {
            wrapper: 'opencode-g',
            displayName: 'OpenCode G',
            loginName: 'GLM / Z.ai',
            toolName: 'OpenCode',
            available: false,
            unavailableReason: 'Install OpenCode',
          },
        ),
      );
      await openBlocked(view);
      const line = must(view.container.querySelector('[data-runtime-blocked="opencode-g"]'), 'the line');
      expect(line.parentElement?.textContent).toContain('OpenCode G (OpenCode)');
      expect(line.parentElement?.textContent).toContain('Install OpenCode');
      const link = must(blockedFold(view)?.querySelector('a'), 'the link');
      expect(link.textContent).toBe('Set them up in Settings');
      expect(link.getAttribute('href')).toBe('/d/box/settings/runtimes/runtimes');
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('say a greyed tile as "<name> (<harness>)" with its reason', async () => {
    const { view, again } = await draw(storeOf(...ROSTER), [], { start: 'codex-c' });
    await again([{ agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }]);
    expect(tile(view, 'codex-c').textContent).toStartWith('Codex C (Codex)');
    expect(tile(view, 'codex-c').textContent).toContain('Out of quota until');
  });

  it('put the runtime with the most left first, and keep the daemon’s order among equals and unmeasured ones', async () => {
    const { view } = await draw(storeOf(...ROSTER), USED);
    // Codex C: the tighter window leaves 80; Claude A has 10 left; Claude D has no reading and comes after every one that was read.
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['codex-c', 'claude-a', 'claude-d']);
  });

  it('fill in the tile drawn first, the one with the most left, when nothing else says which', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER), USED);
    expect(seen.value).toBe('codex-c');
    expect(tile(view, 'codex-c').getAttribute('aria-checked')).toBe('true');
  });

  it('fill in the machine’s default before the tile drawn first, and a runtime a link names before both', async () => {
    const withDefault = [
      { wrapper: 'claude-a', displayName: 'Claude A' },
      { wrapper: 'codex-c', displayName: 'Codex C' },
      { wrapper: 'claude-d', displayName: 'Claude D', credentialId: 'login-claude-d', isDefault: true as const },
    ] as const;
    const standing = await draw(storeOf(...withDefault), USED);
    expect(standing.seen.value).toBe('claude-d');
    const named = await draw(storeOf(...withDefault), USED, { preferred: 'claude-a' });
    expect(named.seen.value).toBe('claude-a');
    // A default that cannot start is not filled in: the first drawn one is.
    const spent = await draw(storeOf(...withDefault), [
      ...USED,
      { agent: 'login-claude-d', atLimit: true, retryAt: NOW + 2 * HOUR },
    ]);
    expect(spent.seen.value).toBe('codex-c');
  });

  it('leave a runtime Ferretry made by itself off the page, unless the draft or a link names it', async () => {
    const roster = [
      { wrapper: 'claude-a', displayName: 'Claude A' },
      { wrapper: 'claude-made', displayName: 'Claude made', unasked: true as const },
      { wrapper: 'codex-c', displayName: 'Codex C' },
    ] as const;
    const plain = await draw(storeOf(...roster));
    expect(tiles(plain.view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['claude-a', 'codex-c']);
    expect(blockedFold(plain.view), 'not blocked either: it is simply not offered').toBeNull();
    const named = await draw(storeOf(...roster), [], { preferred: 'claude-made' });
    expect(tiles(named.view).map(candidate => candidate.dataset.runtimeTile)).toContain('claude-made');
    expect(named.seen.value).toBe('claude-made');
    const drafted = await draw(storeOf(...roster), [], { start: 'claude-made' });
    expect(tiles(drafted.view).map(candidate => candidate.dataset.runtimeTile)).toContain('claude-made');
  });

  it('draw three lines on every card: the name and what is left, the model and the harness, the bar and when it refills', async () => {
    const { view } = await draw(
      storeOf(
        {
          wrapper: 'claude-a',
          displayName: 'Claude A',
          loginName: 'Claude · Studio',
          toolName: 'Claude Code',
          defaultModel: 'opus[1m]',
        },
        { wrapper: 'codex-c', displayName: 'ChatGPT', loginName: 'ChatGPT', toolName: 'Codex' },
      ),
      [{ agent: 'login-claude-a', fiveHourPercent: 13, fiveHourResetAt: NOW + 3 * 24 * HOUR }],
    );
    const claude = tile(view, 'claude-a');
    const words = (card: HTMLElement, part: string) => card.querySelector(`.fy-rt-card__${part}`)?.textContent;
    expect(words(claude, 'name')).toBe('Claude A');
    expect(words(claude, 'left')).toBe('87% left');
    // The model, the harness, and the login: its name is not in the runtime's name, so it is said once.
    expect(words(claude, 'second')).toBe('Opus (1M context) · Claude Code · Studio');
    expect(words(claude, 'refill')).toMatch(/^refills /u);
    expect(claude.querySelector('.fy-usage-bar__fill')).not.toBeNull();
    const codex = tile(view, 'codex-c');
    // No model set: no model word. The login is the runtime's own name: never said twice.
    expect(words(codex, 'second')).toBe('Codex');
    expect(codex.textContent).not.toContain('@');
    expect(claude.querySelector('[data-runtime-harness]')).toBeNull();
  });

  it('say the login only when its name is not in the runtime’s name already', async () => {
    const { view } = await draw(
      storeOf(
        { wrapper: 'claude-a', displayName: 'Claude Work', loginName: 'Claude · Work' },
        { wrapper: 'claude-d', displayName: 'Claude D', loginName: 'Claude · Work' },
      ),
    );
    expect(tile(view, 'claude-a').querySelector('.fy-rt-card__second')?.textContent).toBe('Claude Code');
    expect(tile(view, 'claude-d').querySelector('.fy-rt-card__second')?.textContent).toBe('Claude Code · Work');
  });

  it('say "Not read yet" in grey with an empty dashed bar where nothing was read, never 100 and never 0', async () => {
    const { view } = await draw(storeOf(...ROSTER), [{ agent: 'login-claude-a', fiveHourPercent: 40 }]);
    const unread = tile(view, 'codex-c');
    expect(unread.querySelector('.fy-rt-card__left')?.textContent).toBe('Not read yet');
    expect(unread.querySelector('.fy-rt-card__left')?.getAttribute('data-state')).toBe('unread');
    expect(unread.querySelector('.fy-usage-bar__track')?.hasAttribute('data-unknown')).toBe(true);
    expect(unread.querySelector('.fy-usage-bar__fill')).toBeNull();
    expect(unread.textContent).not.toContain('100%');
    expect(unread.textContent).not.toContain('0%');
    expect(tile(view, 'claude-a').querySelector('.fy-usage-bar__track')?.hasAttribute('data-unknown')).toBe(false);
  });

  it('put the ones that were read first, most left on top, and those not read after them', async () => {
    const { view } = await draw(storeOf(...ROSTER), [
      { agent: 'login-claude-a', fiveHourPercent: 90 },
      { agent: 'login-claude-d', fiveHourPercent: 20 },
    ]);
    // claude-d (80 left) before claude-a (10 left), then codex-c nobody read; claude-b cannot start and is folded.
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['claude-d', 'claude-a', 'codex-c']);
  });

  it('say loud that a login needs signing in, and nothing at all of one that renews itself', async () => {
    const store = new AccountPickerStore({
      catalog: async () => ({
        accounts: ROSTER.slice(0, 1)
          .concat(ROSTER[3])
          .map(account => pickerAccount(account)),
      }),
      health: async () => ({
        health: healthMap(
          pickerHealth('login-claude-a', 'refresh_due'),
          pickerHealth('login-claude-d', 'needs_sign_in'),
        ),
        error: null,
      }),
      checkHealth: async () => ({ health: new Map(), error: null }),
    });
    const { view } = await draw(store, [
      { agent: 'login-claude-a', fiveHourPercent: 10 },
      { agent: 'login-claude-d', fiveHourPercent: 10 },
    ]);
    expect(tile(view, 'claude-a').textContent).not.toContain('Refresh due');
    expect(tile(view, 'claude-a').textContent).not.toContain('refresh');
    expect(tile(view, 'claude-d').querySelector('.fy-rt-card__problem')?.textContent).toBe('Needs sign-in');
  });

  it('have no ellipsis anywhere in a card: words wrap', () => {
    // The cards' sheet cuts nothing with dots (a name is whole; two of one login differ at the END of their names).
    const css = require('node:fs').readFileSync(
      require('node:path').join(import.meta.dir, '../../../app/components/runtime-words.css'),
      'utf8',
    ) as string;
    expect(css).not.toContain('text-overflow');
    expect(css).toContain('overflow-wrap: anywhere');
  });

  it('say above the tiles, once, that none can start and when the first is back, and prefill nothing', async () => {
    const { view, seen } = await draw(
      storeOf(
        { wrapper: 'claude-a', displayName: 'Claude A' },
        { wrapper: 'codex-c', displayName: 'Codex C' },
        {
          wrapper: 'claude-b',
          displayName: 'Claude B',
          available: false,
          unavailableReason: 'Claude is not installed',
        },
      ),
      [
        { agent: 'login-claude-a', atLimit: true, retryAt: NOW + 5 * HOUR },
        { agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR },
      ],
    );
    const lines = view.container.querySelectorAll('[data-runtime-none-can-start][role="status"]');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toStartWith('No runtime can start now. The first one is back at ');
    expect(tiles(view)).toHaveLength(0);
    expect(seen.value).toBe('');
  });

  it('say only that none can start when no time is known, and say nothing while any can', async () => {
    // The button needs the machine the page is on; the address names it.
    window.history.pushState({}, '', '/d/box/new');
    const none = await draw(
      storeOf({
        wrapper: 'claude-a',
        displayName: 'Claude A',
        available: false,
        unavailableReason: 'Claude is not installed',
      }),
    );
    // Nothing is quota-blocked here: it waits for a person (a program that is not installed), so the line says what to do and one button goes to the setup.
    expect(none.view.container.querySelector('[data-runtime-none-can-start]')?.textContent).toBe(
      'No runtime is ready yet. Set one up to start a ferret.Set up',
    );
    expect(none.view.container.querySelectorAll('[data-runtime-none-can-start] button')).toHaveLength(1);
    window.history.pushState({}, '', '/');
    const some = await draw(storeOf(...ROSTER));
    expect(some.view.container.querySelector('[data-runtime-none-can-start]')).toBeNull();
  });

  it('keep a runtime pickable on an old reading, with "Quota reading is old" in place of its figures', async () => {
    const usage: UsageAccountView[] = [
      { agent: 'login-claude-a', atLimit: true, retryAt: NOW + 3 * HOUR, fiveHourPercent: 100 },
    ];
    const { view, seen } = await draw(storeOf(...ROSTER), usage, { usageAt: NOW - 20 * 60_000 });
    expect(tile(view, 'claude-a').disabled).toBe(false);
    expect(tile(view, 'claude-a').textContent).toContain('Quota reading is old');
    expect(tile(view, 'claude-a').textContent).not.toContain('at limit');
    expect(tile(view, 'claude-a').textContent).not.toContain('%');
    // It is pickable, but its figures cannot be trusted: it is drawn after the ones nobody read and is not the one filled in.
    expect(seen.value).toBe('codex-c');
  });

  it('leave a runtime pickable when the usage read failed or has no row for it, and say nothing about quota', async () => {
    const failed = await draw(storeOf(...ROSTER), [], { usageAt: null });
    expect(tiles(failed.view).filter(candidate => !candidate.disabled)).toHaveLength(3);
    expect(failed.view.container.textContent).not.toContain('Quota reading');
    const missing = await draw(storeOf(...ROSTER), [{ agent: 'login-codex-c', fiveHourPercent: 5 }]);
    expect(tile(missing.view, 'claude-a').disabled).toBe(false);
    expect(tile(missing.view, 'claude-a').textContent).not.toContain('Quota reading');
  });

  it('let the clock alone unblock a tile: the reading ages, with no new read', async () => {
    const usage: UsageAccountView[] = [{ agent: 'login-claude-a', atLimit: true, retryAt: NOW + 5 * HOUR }];
    const { view, seen, again } = await draw(storeOf(...ROSTER), usage);
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).not.toContain('claude-a');
    expect(await openBlocked(view)).toHaveProperty('claude-a');
    expect(seen.value, 'the next usable one is chosen').toBe('codex-c');
    await again(usage, { now: NOW + 16 * 60_000 });
    expect(tile(view, 'claude-a').disabled).toBe(false);
    expect(tile(view, 'claude-a').textContent).toContain('Quota reading is old');
  });

  it('draw nothing, order nothing and fill nothing until the first usage read has finished, then put the usable first', async () => {
    let told = 0;
    const usage: UsageAccountView[] = [{ agent: 'login-claude-a', atLimit: true, retryAt: NOW + 5 * HOUR }];
    // The roster answers first (a store that already holds it): Usage has not, so nothing can be said of who is out of quota.
    const { view, seen, again } = await draw(storeOf(...ROSTER), [], {
      usageSettled: false,
      settledTold: () => (told += 1),
    });
    expect(tiles(view), 'no tile is drawn from nothing').toHaveLength(0);
    expect(seen.value, 'nothing is filled in from nothing').toBe('');
    expect(told, 'the page is not told the field is read').toBe(0);

    await again(usage, { usageSettled: true });
    // Claude A is the daemon's first runtime and is out of quota: it never was a tile, so it is not first-then-greyed at the top.
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['codex-c', 'claude-d']);
    expect(Object.keys(await openBlocked(view))).toEqual(['claude-a', 'claude-b']);
    expect(blockedFold(view)?.querySelector('[data-fold-toggle]')?.textContent).toContain(
      '1 needs setup, 1 out of quota',
    );
    expect(seen.value).toBe('codex-c');
    expect(told).toBeGreaterThan(0);
  });

  it('count a failed or absent usage read as read: the tiles are drawn by the daemon’s own facts', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER), [], { usageSettled: true, usageAt: null });
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual(['claude-a', 'codex-c', 'claude-d']);
    expect(seen.value).toBe('claude-a');
  });

  it('never move a runtime the person picked to another login: it empties the choice, and takes it back when usable again', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), []);
    await interact(() => tile(view, 'codex-c').click());
    expect(seen.value).toBe('codex-c');

    await again([{ agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }]);
    expect(tile(view, 'codex-c').disabled, 'the picked one greys in place').toBe(true);
    expect(seen.value, 'and Start is left to say "Choose a runtime first", not moved to another login').toBe('');
    expect(seen.chosen).toBeNull();
    expect(tiles(view).filter(candidate => candidate.getAttribute('aria-checked') === 'true')).toHaveLength(0);

    await again([]);
    expect(tile(view, 'codex-c').disabled).toBe(false);
    expect(seen.value, 'back on the one they picked').toBe('codex-c');
    expect(seen.chosen?.account.wrapper).toBe('codex-c');
  });

  it('still fills in for a pick that is gone from the offer (Continue with another harness)', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), []);
    await interact(() => tile(view, 'codex-c').click());
    expect(seen.value).toBe('codex-c');
    // The page now names the harness of a picked conversation: the pick is not in the offer any more, so the best one that is gets filled.
    await again([], { harness: 'claude-code' });
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).not.toContain('codex-c');
    expect(seen.value).toBe('claude-a');
  });

  it('counts pressing the tile that is already filled in as the person’s pick', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), []);
    expect(seen.value, 'filled in by the picker').toBe('claude-a');
    await interact(() => tile(view, 'claude-a').click());
    await again([{ agent: 'login-claude-a', atLimit: true, retryAt: NOW + 2 * HOUR }]);
    expect(tile(view, 'claude-a').disabled).toBe(true);
    expect(seen.value, 'not moved to another login').toBe('');
    await again([]);
    expect(seen.value).toBe('claude-a');
  });

  it('counts the runtime a kept form comes back with as the person’s pick: spent meanwhile, it is left empty, not moved', async () => {
    const kept = { start: 'codex-c', preferred: 'codex-c' };
    const { seen, again } = await draw(
      storeOf(...ROSTER),
      [{ agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }],
      kept,
    );
    expect(seen.value, 'not the first usable one').toBe('');
    expect(seen.chosen).toBeNull();
    await again([], { preferred: 'codex-c' });
    expect(seen.value, 'taken back when it can start again').toBe('codex-c');
  });

  it('counts a runtime a Launch button named as the person’s pick: it is not moved when it runs out', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), [], { preferred: 'codex-c' });
    expect(seen.value, 'filled in from the hint').toBe('codex-c');
    await again([{ agent: 'login-codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }], { preferred: 'codex-c' });
    expect(tile(view, 'codex-c').disabled).toBe(true);
    expect(seen.value, 'left empty, not moved to the first usable one').toBe('');
    await again([], { preferred: 'codex-c' });
    expect(seen.value).toBe('codex-c');
  });
});
