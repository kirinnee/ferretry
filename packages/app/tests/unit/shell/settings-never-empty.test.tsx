import { describe, expect, test } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { scopeOf } from '../../../src/shell/settings-tab.ts';
import {
  LOOKED_WORDS,
  LOOKING_WORDS,
  MACHINE_AWAY_MS,
  settingsOfflineWords,
} from '../../../src/shell/settings-offline-line.tsx';
import { interact } from '../../support/dom.ts';
import { bootApp, pass, settle } from './frame-fixtures.tsx';

/**
 * NO SETTINGS PAGE IS EVER ITS HEADING ALONE (the owner's picture: Settings › Audio › Voice mode, with the computer away, was a title
 * and nothing under it: no word why, no way out). The class, not the one page: EVERY settings tab of EVERY compiled plugin, in the two
 * ways a machine fails a read: it never answers, and it answers with an error. A tab added tomorrow is walked by itself, because the
 * list is the generated registry.
 */

const TABS = generated.surfaces.flatMap(entry =>
  (entry.manifest.ui?.settings ?? []).map(tab => ({
    plugin: entry.id,
    id: tab.id,
    label: tab.label,
    scope: scopeOf(tab),
  })),
);

const MACHINE = 'ws';

/** The longest a tab's lazily loaded view may take to appear on a busy machine; a tab that says something leaves the wait at once. */
const VIEW_WAIT_MS = 15_000;
/** The REAL clock in ms: `Date.now` and `performance.now` are the page clock here (it moves with every `settle`), so a real wait is measured with this. */
const realNow = (): number => Number(process.hrtime.bigint() / 1_000_000n); // not-a-budget: the end of a wait for a lazy view, not a speed limit

/** The page clock moved past the 3 s a machine must be gone before the page calls it away (a healthy start through the relay never shows the line). */
const settleFor = (_container?: HTMLElement): Promise<void> => pass(MACHINE_AWAY_MS + 200);
const pathOf = (tab: { readonly plugin: string; readonly id: string }): string =>
  `/d/${MACHINE}/settings/${tab.plugin}/${tab.id}`;

/**
 * Whether the open tab says something while its machine fails to answer: the offline line is on it (the shell draws it over every machine
 * page; a device page that reads the machine draws its own), or it is a page with nothing waiting and with words of its own besides its heading.
 */
const says = (container: HTMLElement, scope: string): boolean => {
  const page = container.querySelector('.fy-settings-page');
  if (page === null) return false;
  // A wheel of a page's own (not the one a `Loading` draws, which the stylesheet hides under the line) is the same fault as a loader.
  if ([...page.querySelectorAll('.fy-spinner')].some(wheel => wheel.closest('[data-loading]') === null)) return false;
  // A machine page: the shell draws the line and marks the page, and one stylesheet rule keeps every loader under it from turning (`shell.css`).
  if (scope !== 'device')
    return page.hasAttribute('data-machine-offline') && page.querySelector('[data-settings-offline]') !== null;
  // A device page decides for itself: the line is its own, and NO loader turns under it (a wheel for ever is the same fault).
  if (page.querySelector('[data-loading]') !== null) return false;
  if (page.querySelector('[data-settings-offline]') !== null) return true;
  const copy = page.cloneNode(true) as HTMLElement;
  for (const part of copy.querySelectorAll('.fy-settings-title')) part.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim() !== '';
};

describe('every settings tab says something while its machine fails to answer', () => {
  test('the walk covers the registry', () => {
    expect(TABS.length).toBeGreaterThan(20);
  });

  for (const reads of ['never', 'error'] as const)
    test(`${reads === 'never' ? 'a machine that never answers' : 'a machine that answers with an error'}: no tab is its heading alone`, async () => {
      const empty: string[] = [];
      for (const tab of TABS) {
        const app = await bootApp({ surfaces: generated.surfaces, machines: [MACHINE], path: pathOf(tab), reads });
        try {
          await settleFor();
          // A tab whose view loads on first use (a dynamic import) needs a few more turns before it draws anything of its own.
          // A page that mounts late (a lazy view) counts its own 3 s from its opening: give it the turns.
          for (let turn = 0; turn < 3 && !says(app.view.container, tab.scope); turn += 1) await settleFor();
          for (let turn = 0; turn < 8 && !says(app.view.container, tab.scope); turn += 1) await settle();
          // A lazy view's chunk can take real milliseconds, or a second on a busy machine: wait until the view is THERE (a condition, not a count of looks),
          // with a generous end that only a tab that really stays empty ever reaches.
          for (const end = realNow() + VIEW_WAIT_MS; realNow() < end && !says(app.view.container, tab.scope); ) {
            await Bun.sleep(20);
            await settle();
          }
          if (!says(app.view.container, tab.scope)) empty.push(`${tab.plugin}/${tab.id} (${tab.label})`);
        } finally {
          await app.view.unmount();
        }
      }
      expect(empty).toEqual([]);
    }, 240_000);

  test('the shell says why above every machine tab, and not above a page that is this device only', async () => {
    const machineTab = TABS.find(tab => tab.scope === 'machine');
    if (machineTab === undefined) throw new Error('no machine tab in the registry');
    const app = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: pathOf(machineTab),
      reads: 'never',
    });
    try {
      await settleFor(app.view.container);
      const line = app.view.container.querySelector('.fy-settings-page [data-settings-offline]');
      expect(line?.textContent).toContain(settingsOfflineWords('ws-host'));
      expect(line?.querySelector('[data-settings-look-again]')?.textContent).toBe('Look again now');
    } finally {
      await app.view.unmount();
    }
    const deviceTab = TABS.find(tab => tab.scope === 'device');
    if (deviceTab === undefined) return;
    const other = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: pathOf(deviceTab),
      reads: 'never',
    });
    try {
      await settleFor(other.view.container);
      expect(other.view.container.querySelector('.fy-settings-page [data-settings-offline]')).toBeNull();
    } finally {
      await other.view.unmount();
    }
  }, 60_000);
});

describe('the offline line waits out the moment a machine is still being connected to', () => {
  const boot = async () => {
    const tab = TABS.find(candidate => candidate.scope === 'machine');
    if (tab === undefined) throw new Error('no machine tab in the registry');
    return bootApp({ surfaces: generated.surfaces, machines: [MACHINE], path: pathOf(tab), reads: 'never' });
  };
  const line = (app: Awaited<ReturnType<typeof boot>>): Element | null =>
    app.view.container.querySelector('.fy-settings-page [data-settings-offline]');

  test('a machine that is live after 2 s never shows the line', async () => {
    const app = await boot();
    try {
      await pass(2_000);
      expect(line(app)).toBeNull();
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(line(app)).toBeNull();
      expect(app.view.container.querySelector('.fy-settings-page')?.hasAttribute('data-machine-offline')).toBe(false);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('a machine gone for 3 s shows the line and hides the loaders; it leaves by itself when the machine is live', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS - 500);
      expect(line(app)).toBeNull();
      await pass(1_000);
      expect(line(app)).not.toBeNull();
      expect(app.view.container.querySelector('.fy-settings-page')?.hasAttribute('data-machine-offline')).toBe(true);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await settle();
      expect(line(app)).toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  const looked = (app: Awaited<ReturnType<typeof boot>>): string | undefined =>
    app.view.container.querySelector('[data-settings-looked]')?.textContent ?? undefined;
  const lookButton = (app: Awaited<ReturnType<typeof boot>>): HTMLButtonElement | null | undefined =>
    line(app)?.querySelector<HTMLButtonElement>('[data-settings-look-again]');

  test('"Look again now" dials again, says Looking… (no result claimed) for 3 s, and only then, still away, "still offline"', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 200);
      const dialled = app.machine(MACHINE).transport.eventStreams;
      expect(looked(app)).toBeUndefined();
      await interact(() => lookButton(app)?.click());
      expect(looked(app)).toBe(LOOKING_WORDS);
      expect(app.view.container.querySelector('[data-settings-looked]')?.getAttribute('role')).toBe('status');
      expect(app.machine(MACHINE).transport.eventStreams).toBeGreaterThan(dialled);
      const dialledOnPress = app.machine(MACHINE).transport.eventStreams;
      // Not `disabled` (that would drop the keyboard focus): aria-disabled keeps it, and a second press dials nothing.
      expect(lookButton(app)?.disabled).toBe(false);
      expect(lookButton(app)?.getAttribute('aria-disabled')).toBe('true');
      lookButton(app)?.focus();
      // A second press 1.5 s in: it dials nothing and does not restart the 3 s (at 3.2 s after the FIRST press it says "still offline").
      await pass(1_500);
      await interact(() => lookButton(app)?.click());
      expect(app.machine(MACHINE).transport.eventStreams).toBe(dialledOnPress);
      expect(document.activeElement).toBe(lookButton(app) ?? null);
      expect(looked(app)).toBe(LOOKING_WORDS);
      await pass(1_700);
      expect(looked(app)).toBe(LOOKED_WORDS);
      expect(lookButton(app)?.getAttribute('aria-disabled')).toBeNull();
      expect(document.activeElement).toBe(lookButton(app) ?? null);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('a press, and the machine is back after 1 s: nothing of the line is left', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 200);
      await interact(() => lookButton(app)?.click());
      await pass(1_000);
      expect(looked(app)).toBe(LOOKING_WORDS);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(500);
      expect(line(app)).toBeNull();
      expect(looked(app)).toBeUndefined();
      await pass(MACHINE_AWAY_MS + 7_000);
      expect(looked(app)).toBeUndefined();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('what a page has read stays through a short drop of the machine', () => {
  test('Terminals › Ferret limits: the read card stands through away and back, and is read again behind it', async () => {
    const app = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: `/d/${MACHINE}/settings/terminals/limits`,
      answers: {
        'GET /v1/cgroups/config': {
          switchedOn: true,
          enforcement: 'cgroups',
          file: 'limits.yaml',
          lines: ['ferrets together may use 56 GB of memory'],
          warnings: [],
        },
      },
    });
    try {
      const machine = app.machine(MACHINE);
      const badge = (): Element | null => app.view.container.querySelector('[data-limits-badge]');
      const line = (): Element | null => app.view.container.querySelector('.fy-settings-page [data-settings-offline]');
      const reads = (): number => machine.transport.requests.filter(r => r.path === '/v1/cgroups/config').length;
      await interact(async () => machine.transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      const card = badge();
      expect(card).not.toBeNull();
      const before = reads();

      await interact(async () => machine.transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(line()).not.toBeNull();
      expect(badge()).toBe(card);

      await interact(async () => machine.transport.openFeed());
      await pass(500);
      expect(line()).toBeNull();
      expect(badge()).toBe(card);
      expect(reads()).toBeGreaterThan(before);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});
