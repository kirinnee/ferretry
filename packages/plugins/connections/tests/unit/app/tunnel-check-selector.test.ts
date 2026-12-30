/**
 * Choosing "Tunnel only" runs the check from this device first, and keeps the choice only when it passes: the machine
 * would otherwise lose its page the moment it was chosen (the preference change replaces the page's sessions).
 */
import { afterEach, expect, test } from 'bun:test';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { createElement } from 'react';
import {
  CarrierPreferenceSelector,
  TUNNEL_CHECKING,
} from '../../../app/features/carrier/carrier-preference-selector.tsx';
import type { CarrierSetting } from '../../../app/lib/carrier-preference.ts';
import { type TunnelCheck, tunnelCheckCannotOpen } from '../../../app/lib/tunnel-blocked.ts';

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const ADDRESS = 'https://abc.tunnel.example';

const choose = async (view: Mounted, setting: string): Promise<void> => {
  const input = must(view.container.querySelector<HTMLInputElement>(`input[value="${setting}"]`), `radio ${setting}`);
  await interact(() => input.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};
const settle = async (): Promise<void> => {
  await interact(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

async function selector(check: (() => Promise<TunnelCheck>) | undefined, value: CarrierSetting = 'default') {
  const chosen: CarrierSetting[] = [];
  mounted = await mount(
    createElement(CarrierPreferenceSelector, {
      legend: 'Connection preference',
      value,
      onChange: setting => void chosen.push(setting),
      availability: { webrtc: true, tunnelPublished: true, checkTunnel: check },
    }),
  );
  return { view: mounted, chosen };
}

test('a tunnel this device can open is kept, after the check', async () => {
  let release: (value: TunnelCheck) => void = () => undefined;
  const { view, chosen } = await selector(() => new Promise<TunnelCheck>(resolve => (release = resolve)));

  await choose(view, 'tunnel');

  // While it checks, nothing is kept and the person is told what is happening.
  expect(chosen).toEqual([]);
  expect(view.container.querySelector('[data-tunnel-check="checking"]')?.textContent).toBe(TUNNEL_CHECKING);
  release({ ok: true });
  await settle();
  expect(chosen).toEqual(['tunnel']);
  expect(view.container.querySelector('[data-tunnel-check]')).toBeNull();
});

test('a tunnel this device cannot open is NOT kept: the way stays as it was, and the words say which side fails', async () => {
  const { view, chosen } = await selector(async () => ({ ok: false, reason: tunnelCheckCannotOpen(ADDRESS) }));

  await choose(view, 'tunnel');
  await settle();

  expect(chosen).toEqual([]);
  const said = view.container.querySelector('[data-tunnel-check="failed"]')?.textContent ?? '';
  expect(said).toContain('Tunnel only was not kept.');
  expect(said).toContain('This device cannot open abc.tunnel.example');
  expect(said).toContain('Your connection stays as it was.');
});

test('every other choice is kept at once, with no check', async () => {
  let asked = 0;
  const { view, chosen } = await selector(async () => {
    asked += 1;
    return { ok: true };
  });

  await choose(view, 'relay');

  expect(chosen).toEqual(['relay']);
  expect(asked).toBe(0);
});

test('a check that throws is a failed check, not a kept choice', async () => {
  const { view, chosen } = await selector(async () => {
    throw new Error('invented');
  });

  await choose(view, 'tunnel');
  await settle();

  expect(chosen).toEqual([]);
  expect(view.container.querySelector('[data-tunnel-check="failed"]')?.textContent).toContain(
    'Tunnel only was not kept.',
  );
});

test('where nothing can check, the choice is kept as it always was', async () => {
  const { view, chosen } = await selector(undefined);

  await choose(view, 'tunnel');

  expect(chosen).toEqual(['tunnel']);
});
