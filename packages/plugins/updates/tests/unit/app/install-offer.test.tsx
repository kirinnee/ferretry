/**
 * SETTINGS › THIS DEVICE › INSTALL APP (a `device.settings` panel). The shell holds the browser's facts (`useInstallPrompt`, S13);
 * this row only draws them. The offer itself is the shell's `useInstallOffer` (tested beside it), drawn by Home and the setup.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import type { InstallOutcome, InstallPrompt } from '@ferretry/app';
import { deviceViewHarness, installManualClock, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import half from '../../../app/index.ts';
import { InstallAppPanel, InstallAppRow } from '../../../app/views/install-offer.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** The shell's install prompt as a view reads it, with a prompt that answers `outcome` and counts its calls. */
const offered = (
  platform: InstallPrompt['platform'],
  canPrompt: boolean,
  outcome: InstallOutcome = 'accepted',
): InstallPrompt & { readonly calls: { prompted: number } } => {
  const calls = { prompted: 0 };
  return {
    platform,
    canPrompt,
    prompt: async () => {
      calls.prompted += 1;
      return outcome;
    },
    calls,
  };
};

const button = (view: Mounted, attribute: string): HTMLElement =>
  must(view.container.querySelector<HTMLElement>(`button[${attribute}]`), attribute);
const rowOf = (view: Mounted): HTMLElement => must(view.container.querySelector('[data-install-setting]'), 'the row');
const opened = async (view: Mounted): Promise<void> => {
  await interact(() => must(view.container.querySelector<HTMLElement>('[data-setting-info]'), 'the (i)').click());
};

describe('the Install app row', () => {
  it('says where the browser keeps it when it has not offered, and the Share steps on iOS', async () => {
    mounted = await mount(<InstallAppRow prompt={offered('browser', false)} />);
    expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('manual');
    await opened(mounted);
    expect(mounted.container.textContent).toContain('Install app');
    expect(mounted.container.textContent).toContain('This browser has not offered to install Ferretry');
    await mounted.unmount();

    mounted = await mount(<InstallAppRow prompt={offered('ios', false)} />);
    expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('ios');
    await opened(mounted);
    expect(mounted.container.textContent).toContain('Add to Home Screen');
    await mounted.unmount();

    mounted = await mount(<InstallAppRow prompt={offered('installed', false)} />);
    expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('installed');
    await opened(mounted);
    expect(mounted.container.textContent).toContain('is installed on this device');
  });

  it('installs from Settings, whatever the offer was told, and an accepted install needs no words of its own', async () => {
    const prompt = offered('browser', true, 'accepted');
    mounted = await mount(<InstallAppRow prompt={prompt} />);
    expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('prompt');
    await interact(() => button(mounted as Mounted, 'data-install-accept').click());
    expect(prompt.calls.prompted).toBe(1);
    expect(mounted.container.querySelector('[role="status"]')).toBeNull();
  });

  it('Install spins while the browser’s dialog is open, asks once, and is free again after (B5-24)', async () => {
    // The spinner waits out a delay on the page's timers: a manual clock passes it with no real time.
    const clock = installManualClock();
    let answer: (outcome: InstallOutcome) => void = () => undefined;
    let asked = 0;
    const prompt: InstallPrompt = {
      platform: 'browser',
      canPrompt: true,
      prompt: () => {
        asked += 1;
        return new Promise<InstallOutcome>(resolve => {
          answer = resolve;
        });
      },
    };
    mounted = await mount(<InstallAppRow prompt={prompt} />);
    const install = button(mounted, 'data-install-accept');
    await interact(() => {
      install.click();
      install.click();
    });
    expect(asked).toBe(1);
    expect(install.getAttribute('aria-busy')).toBe('true');
    expect(install.getAttribute('aria-disabled')).toBe('true');
    await interact(async () => {
      clock.advance(250);
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(install.textContent).toBe('Installing…');
    expect(install.querySelector('.kt-btn__lead')).not.toBeNull();
    await interact(async () => answer('dismissed'));
    await interact(async () => {
      clock.advance(20);
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    clock.restore();
    expect(install.getAttribute('aria-busy')).toBeNull();
    expect(install.hasAttribute('disabled')).toBe(false);
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toContain('Not installed.');
  });

  it('says so when the reader declines the browser’s dialog, or the browser withdrew its offer', async () => {
    mounted = await mount(<InstallAppRow prompt={offered('browser', true, 'dismissed')} />);
    await interact(() => button(mounted as Mounted, 'data-install-accept').click());
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toContain('Not installed.');
    await mounted.unmount();

    mounted = await mount(<InstallAppRow prompt={offered('browser', true, 'unavailable')} />);
    await interact(() => button(mounted as Mounted, 'data-install-accept').click());
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toContain('withdrew its offer');
  });
});

describe('the views as the shell mounts them', () => {
  const { Harness } = deviceViewHarness({ plugin: 'updates', fragments: [] });

  it('draws the panel from the shell’s install prompt: a browser that was never offered says where its menu is', async () => {
    mounted = await mount(
      <Harness>
        <InstallAppPanel />
      </Harness>,
    );
    expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('manual');
  });

  it('the row is still there, with its Install button, after the offer was put away: a No elsewhere never takes it', async () => {
    globalThis.localStorage.setItem('fy-install-dismissed-v1', '1');
    try {
      const state = { platform: 'browser' as const, canPrompt: true };
      const { Harness: Held } = deviceViewHarness({
        plugin: 'updates',
        fragments: [],
        install: { subscribe: () => () => {}, snapshot: () => state, prompt: async () => 'dismissed' },
      });
      mounted = await mount(
        <Held>
          <InstallAppPanel />
        </Held>,
      );
      expect(rowOf(mounted).getAttribute('data-install-setting')).toBe('prompt');
      expect(mounted.container.querySelector('button[data-install-accept]')).not.toBeNull();
    } finally {
      globalThis.localStorage.removeItem('fy-install-dismissed-v1');
    }
  });

  it('declares one place to the shell, the device.settings panel: the floating line is gone', () => {
    const shell = (
      half as unknown as {
        readonly shell?: {
          readonly deviceSettings?: Record<string, unknown>;
          readonly background?: Record<string, unknown>;
        };
      }
    ).shell;
    expect(typeof shell?.deviceSettings?.['install-app']).toBe('function');
    // No floating line: the offer is the setup's last page and one quiet line on Home, drawn there, never a `background` view.
    expect(shell?.background).toBeUndefined();
  });
});
