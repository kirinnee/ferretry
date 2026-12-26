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
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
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
/** One token per test: a wait ends with the test that began it, never with a count of turns, and never by the next test's reset. */
let token = { over: false };
beforeEach(() => {
  token = { over: false };
});
afterEach(async () => {
  token.over = true;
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
  // The step is drawn through Suspense: wait for the page, its body and its footer, not for a count of turns.
  await until(
    () =>
      pageKey() === 'voice.machine' &&
      root().querySelector('[data-voice-machine-step]') !== null &&
      root().querySelector('[data-step-next]') !== null &&
      root().querySelector('[data-step-quiet]') !== null,
  );
  return gone;
}

/** Lets the page and its promises run, inside `act`, until `done` holds (a busy server only makes it later). */
const until = async (done: () => boolean): Promise<void> => {
  const mine = token;
  while (!mine.over && !done()) await interact(async () => await new Promise(resolve => setTimeout(resolve, 1)));
};
const root = (): HTMLElement => must(view, 'a mounted flow').container;
/** Presses a footer button, then waits until the flow has left this page and the answer is on its way out. */
const press = async (selector: string, gone: { readonly answers: readonly string[] }): Promise<void> => {
  await interact(() => must(root().querySelector<HTMLElement>(selector), selector).click());
  await until(() => pageKey() === 'warden.warden' && gone.answers.length > 0);
};
const pageKey = (): string | null | undefined =>
  root().querySelector('[data-flow-page]')?.getAttribute('data-flow-page');
const installRequests = (requests: readonly string[]): string[] => requests.filter(line => line.includes('/install'));

describe('Voice on this machine inside the real setup flow', () => {
  test('is the page a person is shown (the manifest does not hide it), with Done and Skip in the footer', async () => {
    await openFlow();
    expect(pageKey()).toBe('voice.machine');
    expect(root().querySelector('[data-voice-machine-step]')).not.toBeNull();
    expect(root().querySelector('[data-step-next]')?.textContent).toContain('Next');
    expect(root().querySelector('[data-step-quiet]')?.textContent).toContain('Skip for now');
  });

  test('Skip goes on to the next page, records `skipped`, and asks the machine for no install', async () => {
    const gone = await openFlow();
    await press('[data-step-quiet]', gone);
    expect(pageKey()).not.toBe('voice.machine');
    expect(pageKey()).toBe('warden.warden');
    expect(gone.answers).toEqual(['skipped']);
    expect(installRequests(gone.requests)).toEqual([]);
  });

  test('Done goes on to the next page and records `done`', async () => {
    const gone = await openFlow();
    await press('[data-step-next]', gone);
    expect(pageKey()).toBe('warden.warden');
    expect(gone.answers).toEqual(['done']);
    expect(installRequests(gone.requests)).toEqual([]);
  });
});
