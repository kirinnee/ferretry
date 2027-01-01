/**
 * The Warden's first-run page inside the REAL setup flow (Onboarding's `createSetupFlow` / `FlowPage`), over a fake machine.
 * The page's "Confirm it’s you" must do what the footer's Next does: in the real flow `step.next()` only navigates (it marks
 * the step done and moves on), so the page has to run the registered save itself. What is asserted is what the person can do:
 * a declined passkey stays on the step with nothing written, and a successful one writes `warden.yaml` once and then advances.
 * The flow screen is Onboarding's own (a tests-only carve-out in `context-imports`); the page is this plugin's own, placed in
 * the `onboarding.step` slot with its own deps (the harness shell has no daemon list for the panel's client wiring).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ComponentType, Suspense, type ReactNode } from 'react';
import onboardingApp from '@ferretry/plugin-onboarding/app';
import onboardingManifest from '@ferretry/plugin-onboarding/manifest';
import {
  deviceViewHarness,
  ensureDom,
  fakeReachRow,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
  type PlacedPanel,
  settleUntil,
  WithSlotPanels,
} from '@ferretry/app/testing';
import { WardenStepPage, type WardenStepDeps } from '../../../../app/features/onboarding/warden-step-page.tsx';
import type { WardenConfigPatch } from '../../../../app/wire.ts';
import manifest from '../../../../manifest.ts';
import { fakeWardenClient } from '../../../support/app/clients.ts';
import { wardenConfig } from '../../../support/app/warden.ts';

ensureDom();

const DAEMON = 'fy_daemon_a';

/** What the daemon client throws for `403 grant_step_up_required`. */
const stepUpRefusal = (): Error =>
  Object.assign(new Error('grant_step_up_required: this act needs a recent passkey'), {
    status: 403,
    code: 'grant_step_up_required',
  });

/** A machine whose Warden step is the only step, and whose first `declines` writes of `warden.yaml` are refused for the passkey. */
function machine(declines: number, hold?: Promise<void>) {
  const answers: string[] = [];
  const attempts: WardenConfigPatch[] = [];
  const written: WardenConfigPatch[] = [];
  const steps = (manifest.onboarding ?? []).map(step => ({
    plugin: 'warden',
    id: step.id,
    title: step.title,
    order: step.order,
    side: 'daemon',
    group: 'Warden',
    stepHost: true,
    state: 'pending',
  }));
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
  const deps: WardenStepDeps = {
    client: fakeWardenClient({
      updateConfig: async patch => {
        attempts.push(patch);
        if (attempts.length <= declines) throw stepUpRefusal();
        await hold; // a write the machine has not answered yet (when a test holds it)
        written.push(patch);
        return { config: wardenConfig(), accounts: [], warnings: [] };
      },
    }),
    readFile: async () => ({ exists: false }),
    readKey: async () => 'unknown',
    putKey: async () => undefined,
    readAccounts: async () => [],
    readAnswer: async () => 'none',
    writeAnswer: async () => undefined,
  };
  return { client, deps, answers, attempts, written };
}

let view: Mounted | undefined;
// The flow draws its cover 120 ms after a page that is not ready yet, and on a full computer the page's first answer comes later than that. On this
// clock that wait never runs out by itself.
let clock: ManualClock | undefined;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  clock?.restore();
  clock = undefined;
});

/** The real flow screen, with the real Warden page placed in the `onboarding.step` slot. */
async function openFlow(declines: number, hold?: Promise<void>) {
  const gone = machine(declines, hold);
  const harness = deviceViewHarness({ plugin: 'onboarding', fragments: [] });
  harness.setRows([fakeReachRow({ daemon: DAEMON, machine: 'Studio', client: gone.client })]);
  const panels = (manifest.ui?.panels ?? [])
    .filter(panel => panel.slot === 'onboarding.step')
    .map(
      (panel): PlacedPanel => ({
        plugin: 'warden',
        id: panel.id,
        view: props => <WardenStepPage deps={gone.deps} step={(props as PanelProps).step} />,
      }),
    );
  const onboardingScreens = must(
    onboardingApp.build?.({ manifest: onboardingManifest, client: gone.client } as never)?.screens,
    'the onboarding screens',
  ) as Record<string, unknown>;
  const Flow = must(onboardingScreens.flow, 'the flow screen') as ComponentType;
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
  // The flow screen and the onboarding views behind it are a lazy `import()`: the first one in a process is answered by the
  // disk (and a coverage transpile), not by the event loop, so a fixed count of timer turns can end before it lands. Wait for
  // what the person sees instead: the Warden's page drawn, uncovered, with the footer's Next.
  await settleUntil(
    () =>
      root().querySelector('[data-flow-page="warden.warden"][data-ready]') !== null &&
      root().querySelector('[data-step-next]') !== null,
    () => `the Warden's page in the setup flow; the screen holds: ${root().innerHTML.slice(0, 300)}`,
    interact,
  );
  await settle();
  return gone;
}

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};
const root = (): HTMLElement => must(view, 'a mounted flow').container;
const press = async (selector: string): Promise<void> => {
  await interact(() => must(root().querySelector<HTMLElement>(selector), selector).click());
  await settle();
};
const pageKey = (): string | null | undefined =>
  root().querySelector('[data-flow-page]')?.getAttribute('data-flow-page');
const PATCH: WardenConfigPatch = { enabled: true, layers: { jev: false, llm: false } };

describe('the Warden page inside the real setup flow', () => {
  test('Confirm it’s you stays on the step with nothing written when the passkey is declined again', async () => {
    const machineSide = await openFlow(2);
    expect(pageKey()).toBe('warden.warden');
    await press('[data-step-next]'); // the footer's Next: the machine wants the passkey
    expect(machineSide.attempts).toEqual([PATCH]);
    expect(pageKey()).toBe('warden.warden');
    expect(root().querySelector('[data-flow-commit-error]')?.textContent).toContain('confirm it’s you');
    await press('[data-warden-unlock] button'); // Confirm: the machine asks for the passkey, and it is declined once more
    expect(machineSide.attempts).toEqual([PATCH, PATCH]); // the save really ran again
    expect(machineSide.written).toEqual([]); // nothing was written
    expect(pageKey()).toBe('warden.warden'); // still on the step
    expect(machineSide.answers).toEqual([]); // and it was not marked done
    expect(root().querySelector('[data-warden-unlock] button')).not.toBeNull();
  });

  test('Confirm it’s you writes warden.yaml once on the passkey, and only then goes on', async () => {
    const machineSide = await openFlow(1);
    await press('[data-step-next]'); // refused for want of the passkey
    expect(machineSide.written).toEqual([]);
    expect(pageKey()).toBe('warden.warden');
    expect(machineSide.answers).toEqual([]);
    await press('[data-warden-unlock] button'); // the person confirms: the same save runs and now goes through
    expect(machineSide.written).toEqual([PATCH]); // exactly one write of the file
    expect(machineSide.answers).toEqual(['done']); // the step is recorded done
    expect(pageKey()).not.toBe('warden.warden'); // and the flow has left the Warden's page
    await settle();
    expect(machineSide.attempts).toEqual([PATCH, PATCH]); // nothing wrote again after the move
  });

  test('Confirm it’s you pressed while the footer’s Next is still saving writes once and advances once', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const machineSide = await openFlow(1, gate);
    await press('[data-step-next]'); // refused for want of the passkey: Confirm is drawn
    expect(machineSide.attempts).toEqual([PATCH]);
    await press('[data-step-next]'); // Next again: its write is now pending (the machine has not answered)
    expect(machineSide.attempts).toEqual([PATCH, PATCH]);
    await press('[data-warden-unlock] button'); // Confirm while that save is in flight: it must not start another
    expect(machineSide.attempts).toEqual([PATCH, PATCH]); // still only the one pending write
    await interact(() => release());
    await settle();
    expect(machineSide.written).toEqual([PATCH]); // exactly one PATCH landed
    expect(machineSide.attempts).toEqual([PATCH, PATCH]);
    expect(machineSide.answers).toEqual(['done']); // exactly one advance
    expect(pageKey()).not.toBe('warden.warden');
  });
});
