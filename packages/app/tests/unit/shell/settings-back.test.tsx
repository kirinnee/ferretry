import { describe, expect, test } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { MACHINE_AWAY_MS } from '../../../src/shell/settings-offline-line.tsx';
import { interact } from '../../support/dom.ts';
import { bootApp, pass } from './frame-fixtures.tsx';

/**
 * A MACHINE PAGE OPENED WHILE ITS MACHINE WAS AWAY READS AGAIN WHEN THE MACHINE IS BACK (38 of 58 tabs stayed on "The connection to the
 * machine closed." for good, 22 of them with no button to try again), and never over something done in the page. Ferret limits stands for
 * the class: it reads once on opening, over the machine, and has no read of its own that starts when the machine returns.
 */

const MACHINE = 'ws';
const LIMITS = '/v1/cgroups/config';
const ANSWER = {
  switchedOn: true,
  enforcement: 'cgroups',
  file: 'limits.yaml',
  lines: ['ferrets together may use 56 GB of memory'],
  warnings: [],
};

const boot = () =>
  bootApp({
    surfaces: generated.surfaces,
    machines: [MACHINE],
    path: `/d/${MACHINE}/settings/terminals/limits`,
    answers: { [`GET ${LIMITS}`]: ANSWER },
  });
type App = Awaited<ReturnType<typeof boot>>;
const page = (app: App): Element | null => app.view.container.querySelector('.fy-settings-page');
/** The page's own first element (what the plugin drew under the shell's lines): the same node after a return = not mounted anew. */
const drawn = (app: App): Element | null =>
  page(app)?.querySelector(':scope > :not(h2):not([data-settings-offline]):not([data-settings-back])') ?? null;
const backLine = (app: App): Element | null => app.view.container.querySelector('[data-settings-back]');

describe('a page opened while the machine is away is read again by itself when it is back', () => {
  test('nothing was done in it: it is mounted anew once, with no question', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      expect(page(app)?.hasAttribute('data-machine-offline')).toBe(true);
      const first = drawn(app);
      expect(first).not.toBeNull();
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(page(app)?.hasAttribute('data-machine-offline')).toBe(false);
      expect(backLine(app)).toBeNull();
      expect(first?.isConnected).toBe(false);
      expect(app.view.container.querySelector('[data-limits-badge]')).not.toBeNull();
      // Once: a later drop and return does not mount it anew again (a page opened while the machine was there stays).
      const card = app.view.container.querySelector('[data-limits-badge]');
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 500);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      expect(app.view.container.querySelector('[data-limits-badge]')).toBe(card);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('something was typed in it: nothing is mounted over it; one line, one button, and the press reads again', async () => {
    const app = await boot();
    try {
      await pass(MACHINE_AWAY_MS + 500);
      const section = page(app);
      const title = section?.querySelector('.fy-settings-title');
      expect(title).not.toBeNull();
      await interact(() => title?.dispatchEvent(new Event('input', { bubbles: true })));
      const first = drawn(app);
      expect(first).not.toBeNull();
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(backLine(app)).not.toBeNull();
      expect(first?.isConnected).toBe(true);
      const button = backLine(app)?.querySelector('button');
      expect(button?.textContent).toBe('Read again');
      await interact(() => button?.click());
      await pass(500);
      expect(backLine(app)).toBeNull();
      expect(first?.isConnected).toBe(false);
    } finally {
      await app.view.unmount();
    }
  }, 60_000);

  test('a page opened while the machine was there is never mounted anew by a drop and a return', async () => {
    const app = await boot();
    try {
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(MACHINE_AWAY_MS + 500);
      const card = app.view.container.querySelector('[data-limits-badge]');
      expect(card).not.toBeNull();
      await interact(async () => app.machine(MACHINE).transport.dropFeed());
      await pass(MACHINE_AWAY_MS + 500);
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(800);
      expect(app.view.container.querySelector('[data-limits-badge]')).toBe(card);
      expect(backLine(app)).toBeNull();
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});

describe('the ferret list is no wheel that turns for ever while the machine is away', () => {
  test('after 3 s with nothing saved it says why, with one way out; when the machine is back the line is gone', async () => {
    const app = await bootApp({
      surfaces: generated.surfaces,
      machines: [MACHINE],
      path: `/d/${MACHINE}/ferrets`,
      reads: 'never',
    });
    try {
      const words = (): string => app.view.container.textContent ?? '';
      await pass(MACHINE_AWAY_MS - 500);
      expect(words()).not.toContain('The ferret list can’t be read');
      await pass(1_000);
      expect(words()).toContain('The ferret list can’t be read until it is back.');
      expect(app.view.container.querySelector('[data-settings-look-again]')).not.toBeNull();
      // The side bar's list is no wheel any more (the page beside it is the computer's Home, which has its own places).
      expect(app.view.container.querySelector('.fy-drawer__list')?.textContent ?? '').not.toContain('Reading ferrets…');
      await interact(async () => app.machine(MACHINE).transport.openFeed());
      await pass(500);
      expect(words()).not.toContain('The ferret list can’t be read');
    } finally {
      await app.view.unmount();
    }
  }, 60_000);
});
