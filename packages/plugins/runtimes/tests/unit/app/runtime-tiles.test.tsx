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
  seen,
  start = '',
  noAccounts,
}: {
  readonly store: AccountPickerStore;
  readonly usage: readonly UsageAccountView[];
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
        now={NOW}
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
        usageError={null}
        value={value}
      />
    </>
  );
}

const draw = async (
  store: AccountPickerStore,
  usage: readonly UsageAccountView[] = [],
  extra: { start?: string; noAccounts?: boolean } = {},
) => {
  const seen: Seen = { value: '', chosen: undefined, offered: undefined };
  const view = await mount(<Host seen={seen} store={store} usage={usage} {...extra} />);
  mounted.push(view);
  await settle();
  const again = async (next: readonly UsageAccountView[]) => {
    await view.render(<Host seen={seen} store={store} usage={next} {...extra} />);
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
  { wrapper: 'claude-d', displayName: 'Claude D', credentialId: 'login-claude-b' },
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
      { agent: 'claude-b', fiveHourPercent: 10 },
      { agent: 'codex-c', authOk: false },
      { agent: 'claude-d', atLimit: true, retryAt: NOW + 3 * HOUR },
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
      { agent: 'claude-a', fiveHourPercent: 0, weeklyPercent: 0 },
      { agent: 'codex-c', atLimit: true, retryAt: NOW - HOUR, fiveHourPercent: 100 },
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
      [{ agent: 'codex-c', authOk: false }],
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

  it('grey a runtime that runs out while it is chosen in place, and never keep it chosen', async () => {
    const { view, seen, again } = await draw(storeOf(...ROSTER), [], { start: 'codex-c' });
    expect(seen.value).toBe('codex-c');
    expect(seen.chosen?.account.wrapper).toBe('codex-c');
    const before = tiles(view).map(candidate => candidate.dataset.runtimeTile);

    await again([{ agent: 'codex-c', atLimit: true, retryAt: NOW + 2 * HOUR }]);

    expect(
      tiles(view).map(candidate => candidate.dataset.runtimeTile),
      'nothing moved',
    ).toEqual(before);
    expect(tile(view, 'codex-c').disabled).toBe(true);
    expect(tile(view, 'codex-c').querySelector('[data-runtime-blocked]')?.textContent).toStartWith(
      'Out of quota until ',
    );
    // The choice leaves it for the first runtime that can still start, so a start never names a runtime drawn as blocked.
    expect(seen.value).toBe('claude-a');
    expect(seen.chosen?.account.wrapper).toBe('claude-a');
    expect(tile(view, 'codex-c').getAttribute('aria-checked')).toBe('false');
  });

  it('leave the choice empty, not on a blocked runtime, when the last usable one runs out', async () => {
    const { seen, again } = await draw(storeOf({ wrapper: 'claude-a', displayName: 'Claude A' }), []);
    expect(seen.value).toBe('claude-a');
    await again([{ agent: 'claude-a', authOk: false }]);
    expect(seen.value).toBe('');
    expect(seen.chosen).toBeNull();
    expect(seen.offered).toEqual([]);
  });
});
