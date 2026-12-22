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
const key = async (target: HTMLElement, name: string): Promise<void> =>
  interact(() => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));

const ROSTER = [
  { wrapper: 'claude-a', displayName: 'Claude A' },
  { wrapper: 'claude-b', displayName: 'Claude B', available: false, unavailableReason: 'Claude is not installed' },
  { wrapper: 'codex-c', displayName: 'Codex C' },
  { wrapper: 'claude-d', displayName: 'Claude D', credentialId: 'login-claude-d' },
] as const;

describe('the runtime tiles', () => {
  it('draw every runtime of the machine in one labelled radio group, the one that can start prefilled', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER));
    const group = must(view.container.querySelector('[role="radiogroup"]'), 'the group');
    expect(group.getAttribute('aria-labelledby')).toBe('the-label');
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual([
      'claude-a',
      'codex-c',
      'claude-d',
      'claude-b',
    ]);
    expect(tiles(view).every(candidate => candidate.getAttribute('role') === 'radio')).toBe(true);
    expect(view.container.querySelector('select, [role="combobox"]'), 'no closed box').toBeNull();
    expect(seen.value, 'the first usable runtime in the daemon’s order').toBe('claude-a');
    expect(tile(view, 'claude-a').getAttribute('aria-checked')).toBe('true');
    expect(seen.chosen?.account.wrapper).toBe('claude-a');
  });

  it('grey a runtime that cannot be chosen: disabled, only its reason, never "ready" or a quota', async () => {
    const usage: UsageAccountView[] = [
      { agent: 'login-claude-b', fiveHourPercent: 10 },
      { agent: 'login-codex-c', authOk: false },
      { agent: 'login-claude-d', atLimit: true, retryAt: NOW + 3 * HOUR },
    ];
    const { view } = await draw(storeOf(...ROSTER), usage);
    const reasons = Object.fromEntries(
      tiles(view)
        .filter(candidate => candidate.disabled)
        .map(candidate => [
          candidate.dataset.runtimeTile,
          candidate.querySelector('[data-runtime-blocked]')?.textContent,
        ]),
    );
    expect(reasons['claude-b']).toBe('Claude is not installed');
    expect(reasons['codex-c']).toBe('Not signed in.');
    expect(reasons['claude-d']).toStartWith('Out of quota until ');
    const text = (wrapper: string): string => tile(view, wrapper).textContent ?? '';
    for (const wrapper of ['claude-b', 'codex-c', 'claude-d']) {
      expect(text(wrapper), wrapper).not.toContain('ready');
      expect(text(wrapper), wrapper).not.toContain('%');
    }
    // Greyed does not mean hidden: it is where a person learns why it cannot be chosen.
    expect(tile(view, 'claude-a').disabled).toBe(false);
  });

  it('say "used" once on a runtime with usage windows, and never "at limit" on one that can be chosen', async () => {
    const { view } = await draw(storeOf(...ROSTER), [
      { agent: 'login-claude-a', fiveHourPercent: 0, weeklyPercent: 0 },
      { agent: 'login-codex-c', atLimit: true, retryAt: NOW - HOUR, fiveHourPercent: 100 },
    ]);
    expect(tile(view, 'claude-a').textContent).toContain('5h 0%');
    expect(tile(view, 'claude-a').textContent?.match(/used/g)).toHaveLength(1);
    expect(tile(view, 'claude-a').textContent).toContain('wk 0% used');
    expect(tile(view, 'codex-c').disabled, 'a limit that already lifted holds nobody back').toBe(false);
    expect(tile(view, 'codex-c').textContent).not.toContain('at limit');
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

  it('show every reason when none can be chosen, choose nothing, and tell the page nothing can run', async () => {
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
    expect(tiles(view).every(candidate => candidate.disabled)).toBe(true);
    expect(view.container.querySelectorAll('[data-runtime-blocked]')).toHaveLength(2);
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
    expect(tiles(view).every(candidate => candidate.disabled)).toBe(true);
    expect(seen.value).toBe('');
  });

  it('say only that none can start when no time is known, and say nothing while any can', async () => {
    const none = await draw(
      storeOf({
        wrapper: 'claude-a',
        displayName: 'Claude A',
        available: false,
        unavailableReason: 'Claude is not installed',
      }),
    );
    expect(none.view.container.querySelector('[data-runtime-none-can-start]')?.textContent).toBe(
      'No runtime can start now.',
    );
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
    expect(seen.value, 'and it is the one prefilled').toBe('claude-a');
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
    expect(tile(view, 'claude-a').disabled).toBe(true);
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
    // Claude A is the daemon's first runtime and is out of quota: it is last, not first-then-greyed-in-place at the top.
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual([
      'codex-c',
      'claude-d',
      'claude-a',
      'claude-b',
    ]);
    expect(seen.value).toBe('codex-c');
    expect(told).toBeGreaterThan(0);
  });

  it('count a failed or absent usage read as read: the tiles are drawn by the daemon’s own facts', async () => {
    const { view, seen } = await draw(storeOf(...ROSTER), [], { usageSettled: true, usageAt: null });
    expect(tiles(view).map(candidate => candidate.dataset.runtimeTile)).toEqual([
      'claude-a',
      'codex-c',
      'claude-d',
      'claude-b',
    ]);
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
