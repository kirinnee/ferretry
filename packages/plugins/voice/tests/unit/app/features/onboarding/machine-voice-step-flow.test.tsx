/**
 * "Voice on this machine" inside Onboarding's REAL setup flow (`createSetupFlow` / `FlowPage`), over a fake machine (B5-23 review,
 * blocks 1 and 2). What is asserted is what a person meets, with the step the way the manifest declares it:
 *
 *   - the step is DRAWN (a step declared `asked: false` is settled offscreen and never shown);
 *   - Skip goes on to the next page, records `skipped` and asks the machine for no install;
 *   - Done goes on to the next page and records `done`.
 *
 * The flow screen is Onboarding's own (a tests-only carve-out in `context-imports`); the page is this plugin's own, placed in the
 * `onboarding.step` slot.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ComponentType, Suspense, type ReactNode } from 'react';
import onboardingApp from '@ferretry/plugin-onboarding/app';
import onboardingManifest from '@ferretry/plugin-onboarding/manifest';
import { forSubject } from '@ferretry/app';
import {
  deviceViewHarness,
  ensureDom,
  fakeReachRow,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  type PlacedPanel,
  WithSlotPanels,
} from '@ferretry/app/testing';
import { useStepReady } from '../../../../../app/features/onboarding/use-step-ready.ts';
import { MachineVoiceStep } from '../../../../../app/features/onboarding/machine-voice-step.tsx';
import { LiveVoiceSettingsProvider } from '../../../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../../../app/lib/voice-chat/live-settings.ts';
import { daemonConnection } from '../../../../../app/shell-voice.ts';
import manifest from '../../../../../manifest.ts';

ensureDom();

const DAEMON = 'fy_daemon_a';
const connection = daemonConnection({ daemonId: DAEMON, baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });

/** A machine with nothing installed; every request the voice step makes is kept, so "no install asked" can be proved. */
function machine() {
  const answers: string[] = [];
  const requests: string[] = [];
  // The voice step as the manifest declares it (flags and all), then one more page so "the next page" can be seen.
  const steps = [
    ...(manifest.onboarding ?? [])
      .filter(step => step.side === 'daemon')
      .map(step => ({ plugin: 'voice', ...step, state: 'pending' })),
    { plugin: 'warden', id: 'warden', title: 'Warden', order: 80, side: 'daemon', stepHost: true, state: 'pending' },
  ];
  const client = {
    async call(route: string, request?: { body?: unknown }) {
      if (route === 'GET /v1/onboarding') return { steps, complete: false, setUp: false };
      if (route.startsWith('POST /v1/onboarding')) {
        answers.push(((request ?? {}) as { body: { state: string } }).body.state);
        return {};
      }
      throw new Error(`no route ${route}`);
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  noteClientDaemon(client, DAEMON);
  const createClient = async () =>
    ({
      request: async (path: string, schema: { parse: (value: unknown) => unknown }, options?: { method?: string }) => {
        requests.push(`${options?.method ?? 'GET'} ${path}`);
        return schema.parse({
          state: 'not_installed',
          machine: 'Studio Mac',
          label: 'Parakeet',
          sizeBytes: 700_000_000,
          doneBytes: 0,
          loaded: false,
        });
      },
    }) as never;
  return { client, answers, requests, createClient };
}

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

/** The real flow screen, with this plugin's real machine step placed in the `onboarding.step` slot. */
async function openFlow() {
  const gone = machine();
  const harness = deviceViewHarness({ plugin: 'onboarding', fragments: [] });
  harness.setRows([fakeReachRow({ daemon: DAEMON, machine: 'Studio', client: gone.client })]);
  const Machine = forSubject('voice.machine', props => (
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore(null)}>
      <MachineVoiceStep connection={connection} step={(props as PanelProps).step} createClient={gone.createClient} />
    </LiveVoiceSettingsProvider>
  ));
  const panels = (manifest.ui?.panels ?? [])
    .filter(panel => panel.slot === 'onboarding.step' && panel.id === 'onboarding-machine-voice')
    .map(
      (panel): PlacedPanel => ({
        plugin: 'voice',
        id: panel.id,
        view: props => Machine(props as PanelProps) as ReactNode,
      }),
    );
  // The page after it: any page that says it is ready, so "went on to the next page" can be seen.
  const NextPage = (props: PanelProps) => {
    useStepReady(props.step);
    return <p>The next page</p>;
  };
  const Next = forSubject('warden.warden', NextPage);
  panels.push({ plugin: 'warden', id: 'next', view: props => Next(props as PanelProps) as ReactNode });
  const screens = must(
    onboardingApp.build?.({ manifest: onboardingManifest, client: gone.client } as never)?.screens,
    'the onboarding screens',
  ) as Record<string, unknown>;
  const Flow = must(screens.flow, 'the flow screen') as ComponentType;
  const tree: ReactNode = (
    <harness.Harness place="daemon">
      <WithSlotPanels slots={{ 'onboarding.step': panels }}>
        <Suspense fallback={null}>
          <Flow />
        </Suspense>
      </WithSlotPanels>
    </harness.Harness>
  );
  view = await mount(tree);
  await settle();
  return gone;
}

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const root = (): HTMLElement => must(view, 'a mounted flow').container;
const press = async (selector: string): Promise<void> => {
  await interact(() => must(root().querySelector<HTMLElement>(selector), selector).click());
  await settle();
};
const pageKey = (): string | null | undefined =>
  root().querySelector('[data-flow-page]')?.getAttribute('data-flow-page');
const installRequests = (requests: readonly string[]): string[] => requests.filter(line => line.includes('/install'));

describe('"Install speech now?" inside the real setup flow', () => {
  test('is the page a person is shown (the manifest does not hide it), with the frame’s own Next and Later and no footer of its own', async () => {
    await openFlow();
    expect(pageKey()).toBe('voice.machine');
    expect(root().querySelector('[data-voice-machine-step]')).not.toBeNull();
    expect(root().querySelector('[data-step-next]')?.textContent).toContain('Next');
    expect(root().querySelector('[data-step-later]')).not.toBeNull();
  });

  test('Later goes on to the next page, records `later`, and asks the machine for no install', async () => {
    const gone = await openFlow();
    await press('[data-step-later]');
    expect(pageKey()).toBe('warden.warden');
    expect(gone.answers).toEqual(['later']);
    expect(installRequests(gone.requests)).toEqual([]);
  });

  test('Next on the default ("Not now") goes on, records `done`, and downloads nothing', async () => {
    const gone = await openFlow();
    await press('[data-step-next]');
    expect(pageKey()).toBe('warden.warden');
    expect(gone.answers).toEqual(['done']);
    expect(installRequests(gone.requests)).toEqual([]);
  });

  test('Next after "Install speech now" runs the install on the machine once, then goes on', async () => {
    const gone = await openFlow();
    const radio = [...root().querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input =>
      input.closest('label, [role="radio"], li')?.textContent?.includes('Install speech now'),
    );
    await interact(() => must(radio, 'the Install speech now choice').click());
    await settle();
    expect(installRequests(gone.requests), 'picking is not downloading').toEqual([]);
    await press('[data-step-next]');
    expect(installRequests(gone.requests)).toEqual(['POST /v1/voice/engine/install']);
    expect(pageKey()).toBe('warden.warden');
    expect(gone.answers).toEqual(['done']);
  });
});
