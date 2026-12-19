import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { provideToShell } from '../../../src/connect/provides.ts';
import { type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * THE TOP-CHROME INDICATORS (`ShellProvides.indicators`): a plugin's small device-status control is drawn in the phone's title
 * bar and in the side bar's top row (wide, and the phone's menu), never as a line in the status strip. A throw costs only that
 * indicator, and a plugin with none adds nothing.
 */

const manifest = manifestOf('signal', {
  ui: { screens: [{ id: 'home', path: 'home', nav: { label: 'Home', order: 1 } }] },
});
const signal = entryOf(
  manifest,
  provideToShell(implementApp(manifest, { build: () => ({ screens: { home: () => <p>home page</p> } }) }), {
    indicators: {
      dot: () => <button type="button" aria-label="Signal" data-test-indicator="" />,
      boom: () => {
        throw new Error('indicator failed');
      },
    },
  }),
);

let view: Mounted | null = null;
const quiet = console.error;
afterEach(async () => {
  await view?.unmount();
  view = null;
  console.error = quiet;
});
const all = (selector: string): Element[] => [...(view?.container.querySelectorAll(selector) ?? [])];

describe('the top-chrome indicators', () => {
  test('a phone draws them in the title bar, beside the theme button, and not in the status strip', async () => {
    console.error = () => {};
    const app = await bootApp({ surfaces: [signal], machines: ['d1'], path: '/d/d1/home', viewport: 'phone' });
    view = app.view;
    const inTitle = all('[data-slot="phone-title"] [data-slot="indicators"] [data-test-indicator]');
    expect(inTitle).toHaveLength(1);
    expect(all('[data-slot="status"] [data-test-indicator]')).toHaveLength(0);
    // The one that threw cost only itself.
    expect(all('[data-slot="phone-title"] [data-page-theme-switch]')).toHaveLength(1);
  });

  test('an indicator that throws draws nothing at all, so the phone title bar stays intact', async () => {
    console.error = () => {};
    const app = await bootApp({ surfaces: [signal], machines: ['d1'], path: '/d/d1/home', viewport: 'phone' });
    view = app.view;
    const slot = all('[data-slot="phone-title"] [data-slot="indicators"]');
    expect(slot).toHaveLength(1);
    // Only the working indicator is in the row: no "stopped working" sentence, no status line, from the one that threw.
    expect(slot[0]?.children).toHaveLength(1);
    expect(slot[0]?.querySelector('[role="status"]')).toBeNull();
    expect(slot[0]?.textContent).toBe('');
    expect(all('[data-slot="phone-title"] [data-page-theme-switch]')).toHaveLength(1);
  });

  test('a wide screen draws them in the side bar top row, beside Find', async () => {
    console.error = () => {};
    const app = await bootApp({ surfaces: [signal], machines: ['d1'], path: '/d/d1/home', viewport: 'wide' });
    view = app.view;
    expect(all('[data-slot="drawer"] .fy-drawer__bar [data-test-indicator]')).toHaveLength(1);
    expect(all('[data-slot="status"] [data-test-indicator]')).toHaveLength(0);
  });
});
