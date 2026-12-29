/**
 * A tunnel switch that waits for the owner is a pending approval, not a failure: the Connection screen's offer says so
 * in plain words and names exactly how to approve it, then checks again when asked.
 */
import { afterEach, expect, test } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { installManualClock, interact, type ManualClock, type Mounted, mount, must } from '@ferretry/app/testing';
import { createElement } from 'react';
import {
  CarrierPreferenceSelector,
  tunnelSwitchOffer,
} from '../../../app/features/carrier/carrier-preference-selector.tsx';
import type { TunnelSetResult, TunnelSwitchState } from '../../../app/lib/tunnel-switch.ts';
import {
  TUNNEL_APPROVE_AT_MACHINE,
  TUNNEL_APPROVE_COMMAND,
  TUNNEL_HELD_DETAIL,
  TUNNEL_OFF_SENTENCE,
  type TunnelStatusView,
} from '../../../contract/index.ts';

let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
});

const OFF: TunnelStatusView = {
  enabled: false,
  explicit: false,
  state: 'off',
  tunnelUrl: null,
  sentence: TUNNEL_OFF_SENTENCE,
};
const known = (view: TunnelStatusView): TunnelSwitchState => ({ kind: 'known', view });

const click = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};
const button = (mounted: Mounted, label: string): HTMLElement =>
  must(
    [...mounted.container.querySelectorAll<HTMLElement>('button')].find(each => each.textContent?.includes(label)),
    `button ${label}`,
  );

function card(options: { turnOn: () => Promise<TunnelSetResult>; recheck: () => Promise<TunnelSwitchState> }) {
  return createElement(CarrierPreferenceSelector, {
    legend: 'Connection preference',
    value: 'tunnel',
    onChange: () => undefined,
    availability: {
      webrtc: true,
      tunnel: tunnelSwitchOffer(known(OFF), options.turnOn, options.recheck, { daemon: 'tunnel-machine' }),
    },
  });
}

test('a held "Turn on" is not an error: one Decide opens its Request, the command is for the machine, and no settings page is named', async () => {
  const mounted = await mount(
    card({
      turnOn: async () => ({ kind: 'held', view: OFF, sentences: ['the tunnel is turned on'] }),
      recheck: async () => known(OFF),
    }),
  );
  await click(button(mounted, 'Turn on'));

  const text = mounted.container.textContent ?? '';
  expect(text).toContain('The tunnel is not on yet');
  expect(text).toContain(TUNNEL_HELD_DETAIL);
  expect(text).toContain(TUNNEL_APPROVE_AT_MACHINE);
  expect(text).not.toContain('Settings ›');
  await interact(() => publishHeldFiles('tunnel-machine', new Map([['connections.yaml', 'A3']])));
  expect(mounted.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
  await click(button(mounted, 'Decide'));
  expect(requestOpens.take('tunnel-machine')).toBe('A3');
  await interact(() => publishHeldFiles('tunnel-machine', undefined));
  expect(mounted.container.querySelector('code')?.textContent).toBe('fy config confirm connections.yaml');
  expect(TUNNEL_APPROVE_COMMAND).toBe('fy config confirm connections.yaml');
  expect(mounted.container.querySelector('[data-tunnel-held]')).not.toBeNull();
  expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
  expect(text).not.toContain('failed to handle');
  await mounted.unmount();
});

test('checking before the owner approved says it is still waiting; checking after finds the tunnel on', async () => {
  let answer: TunnelStatusView = OFF;
  const mounted = await mount(
    card({
      turnOn: async () => ({ kind: 'held', view: OFF, sentences: ['x'] }),
      recheck: async () => known(answer),
    }),
  );
  await click(button(mounted, 'Turn on'));
  await click(button(mounted, 'Check again'));
  expect(mounted.container.querySelector('[data-tunnel-still-waiting]')).not.toBeNull();

  answer = { ...OFF, enabled: true, explicit: true, state: 'provisioning', sentence: 'Tunnel: on' };
  await click(button(mounted, 'Check again'));
  expect(mounted.container.querySelector('[data-tunnel-still-waiting]')).toBeNull();
  await mounted.unmount();
});

const wait = (ms: number): Promise<void> =>
  interact(async () => {
    clock?.advance(ms);
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  });

test('"Turn on" spins while the machine works, a second press sends once, and a failure stops the spinner and says why (B5-24)', async () => {
  clock = installManualClock();
  let calls = 0;
  let fail: (reason: Error) => void = () => undefined;
  const mounted = await mount(
    card({
      turnOn: () => {
        calls += 1;
        return new Promise<TunnelSetResult>((_resolve, reject) => {
          fail = reject;
        });
      },
      recheck: async () => known(OFF),
    }),
  );
  const turnOn = button(mounted, 'Turn on');
  await click(turnOn);
  await click(turnOn);
  expect(calls).toBe(1);
  expect(turnOn.getAttribute('aria-busy')).toBe('true');
  expect(turnOn.getAttribute('aria-disabled')).toBe('true');
  await wait(250);
  expect(turnOn.textContent).toContain('Turning on…');
  expect(turnOn.querySelector('.kt-btn__lead')).not.toBeNull();
  await interact(() => fail(new Error('The machine said no.')));
  await wait(20);
  expect(turnOn.getAttribute('aria-busy')).toBeNull();
  expect(turnOn.hasAttribute('disabled')).toBe(false);
  expect(turnOn.textContent).toContain('Turn on');
  expect(mounted.container.querySelector('[data-tunnel-offer-error]')?.textContent).toBe('The machine said no.');
  await mounted.unmount();
});

test('"Check again" shows it is checking, and is free again when the check ends (B5-24)', async () => {
  clock = installManualClock();
  let release: (state: TunnelSwitchState) => void = () => undefined;
  const mounted = await mount(
    card({
      turnOn: async () => ({ kind: 'held', view: OFF, sentences: ['x'] }),
      recheck: () =>
        new Promise<TunnelSwitchState>(resolve => {
          release = resolve;
        }),
    }),
  );
  await click(button(mounted, 'Turn on'));
  const again = button(mounted, 'Check again');
  await click(again);
  expect(again.getAttribute('aria-busy')).toBe('true');
  await wait(250);
  expect(again.textContent).toContain('Checking…');
  await interact(() => release(known(OFF)));
  await wait(20);
  expect(again.getAttribute('aria-busy')).toBeNull();
  expect(mounted.container.querySelector('[data-tunnel-still-waiting]')).not.toBeNull();
  await mounted.unmount();
});

test('while it waits for the owner the card asks by itself, one question at a time', async () => {
  clock = installManualClock();
  let asked = 0;
  let answer: () => void = () => undefined;
  const mounted = await mount(
    card({
      turnOn: async () => ({ kind: 'held', view: OFF, sentences: ['x'] }),
      recheck: () => {
        asked += 1;
        return new Promise<TunnelSwitchState>(resolve => {
          answer = () => resolve(known(OFF));
        });
      },
    }),
  );
  await click(button(mounted, 'Turn on'));
  // A slow link: the first question is still out when the next two are due.
  for (let turn = 0; turn < 3; turn += 1) await wait(5_000);
  expect(asked).toBe(1);
  await interact(() => answer());
  await wait(5_000);
  expect(asked).toBe(2);
  await mounted.unmount();
});
