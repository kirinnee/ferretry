/**
 * The closing page's "What was set for you" rows, with the plugins' REAL pages (Layout, Voice, Speed-ups, Warden) through the real
 * flow. A row's own words ("Off until you add a key.") stand only when a save the page registered really RAN and resolved; a page
 * that had no save, or whose write did not answer in time, never claims it. The pages are drawn offstage by the defaults host and
 * their states are set by `world`, as the machine would have them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { DEFAULT_LAYOUT, type DeviceLayout, type Viewport } from '@ferretry/app';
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
  WithSlotPanels,
} from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { Instant } from '@ferretry/std';
import type { ReactNode } from 'react';
import { AppearanceChoices } from '../../../app/features/setup-flow/appearance-page.tsx';
import { createSetupFlow } from '../../../app/features/setup-flow/setup-flow.tsx';
import { LayoutStep } from '../../../../layouts/app/features/onboarding/layout-step.tsx';
import { LessonsStep } from '../../../../lessons/app/features/onboarding/lessons-step.tsx';
import { fakeLessonsDaemon } from '../../../../lessons/tests/support/app/lessons.ts';
import { ShellsStep } from '../../../../shells/app/features/onboarding/shells-step.tsx';
import { SpeedupsStep } from '../../../../voice/app/features/onboarding/speedups-step.tsx';
import { VoiceStep } from '../../../../voice/app/features/onboarding/voice-step.tsx';
import { DEFAULT_STT_SETTINGS } from '../../../../voice/app/lib/stt/stt-settings.ts';
import { AVAILABLE_RECOGNITION } from '../../../../voice/tests/support/app/browser-recognition.ts';
import { WardenStepPage } from '../../../../warden/app/features/onboarding/warden-step-page.tsx';
import { fakeWardenClient } from '../../../../warden/tests/support/app/clients.ts';
import { wardenConfig } from '../../../../warden/tests/support/app/warden.ts';
import { fakeDaemon } from '../../fixtures/fake-steps/index.ts';
import { WelcomePage } from '../../fixtures/fake-steps/pages.tsx';

ensureDom();

const AT = '2026-11-19T09:00:00.000Z' as Instant;
const A = 'fy_daemon_a';

/** What the real pages stand on in one case. */
const world: {
  voice: typeof DEFAULT_STT_SETTINGS;
  voiceWrites: unknown[];
  keys: { status: () => Promise<{ kind: 'saved'; endsWith: string } | { kind: 'none' }> };
  viewport: Viewport;
  device: DeviceLayout;
  nix: () => Promise<{ kind: 'unreadable' }>;
  warden: Parameters<typeof WardenStepPage>[0]['deps'];
  patches: unknown[];
  lessons: ReturnType<typeof fakeLessonsDaemon>;
  /** What reached the machine or this device, in order: a default written, and a step recorded. */
  order: string[];
} = {
  voice: DEFAULT_STT_SETTINGS,
  voiceWrites: [],
  keys: { status: async () => ({ kind: 'none' }) },
  viewport: 'wide',
  device: {
    overrides: {},
    base: DEFAULT_LAYOUT,
    inForce: DEFAULT_LAYOUT,
    set: () => undefined,
    reset: () => undefined,
  } as DeviceLayout,
  nix: async () => ({ kind: 'unreadable' }),
  warden: undefined as never,
  patches: [],
  lessons: fakeLessonsDaemon(),
  order: [],
};

/** The warden's page over a daemon whose write may wait (`wait`) or is held. */
const wardenWorld = (options: { readonly wait?: Promise<void>; readonly readMs?: number } = {}): void => {
  world.patches = [];
  world.warden = {
    client: fakeWardenClient({
      config: async () => {
        if (options.readMs !== undefined) await new Promise<void>(resolve => setTimeout(resolve, options.readMs));
        return { config: wardenConfig(), accounts: [], warnings: [] };
      },
      updateConfig: async (patch: unknown) => {
        if (options.wait !== undefined) await options.wait;
        world.patches.push(patch);
        world.order.push('written');
        return { config: wardenConfig(), accounts: [], warnings: [] };
      },
    } as never),
    readFile: async () => ({ exists: false }),
    readKey: async () => 'off',
  } as never;
};

const PAGES: Record<string, (step: StepHost) => ReactNode> = {
  'fake-pack.welcome': step => <WelcomePage step={step} />,
  'voice.voice': step => (
    <VoiceStep
      settings={world.voice}
      update={patch => world.voiceWrites.push(patch)}
      voices={null}
      browserSupport={AVAILABLE_RECOGNITION}
      deviceClass="computer"
      step={step}
    />
  ),
  'voice.speedups': step => <SpeedupsStep settings={world.voice} step={step} keys={world.keys as never} />,
  'layouts.layout': step => <LayoutStep step={step} device={world.device} viewport={world.viewport} />,
  'shells.nix': step => <ShellsStep step={step} check={world.nix as never} />,
  'onboarding.appearance': step => (
    <AppearanceChoices theme={null} motion="system" setMotion={() => undefined} step={step} />
  ),
  'lessons.lessons': step => <LessonsStep connection={world.lessons.connection} step={step} />,
  'warden.warden': step => <WardenStepPage deps={world.warden} step={step} />,
};

const stepPanel = (plugin: string, id: string): PlacedPanel => ({
  plugin,
  id,
  view: props => PAGES[String(props.subject)]?.(props.step as StepHost) ?? null,
});

interface Machine {
  readonly id: string;
  readonly name: string;
  readonly steps: ReturnType<typeof fakeDaemon>['steps'];
}

/** The machine's welcome page, then one step the setup never asks (`asked: false`), as the manifests declare them. */
const machineWith = (plugin: string, id: string, side: 'daemon' | 'client'): Machine => ({
  id: A,
  name: 'Studio',
  steps: [
    {
      ...must(
        fakeDaemon(A, 'Studio').steps.find(step => step.id === 'welcome'),
        'a welcome step',
      ),
      state: 'pending',
    },
    { plugin, id, title: id, order: 6, side, stepHost: true as const, asked: false as const, state: 'pending' },
  ] as never,
});

function setup(machine: Machine) {
  const client = {
    async call(route: string, init?: { body?: { state?: string } }) {
      if (route.startsWith('GET /v1/runtimes/setup/scan')) return {};
      if (route === 'GET /v1/onboarding') return { steps: machine.steps, harnesses: [], complete: false, setUp: false };
      if (route === 'GET /v1/onboarding/host-tools') return { platform: 'linux', tools: [] };
      if (route === 'GET /v1/runtimes') return { runtimes: [] };
      if (route === 'GET /v1/config/file') return { text: '', etag: 'e1' };
      if (route.startsWith('POST /v1/onboarding/steps')) world.order.push(`recorded ${init?.body?.state}`);
      return { ...machine.steps[0], state: 'done' };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  noteClientDaemon(client, machine.id);
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  const harness = deviceViewHarness({ plugin: 'onboarding', fragments: [] });
  harness.setRows([fakeReachRow({ daemon: machine.id, machine: machine.name, client })]);
  const Flow = createSetupFlow(client, { storage: () => storage, now: () => AT, search: () => '' });
  const slots = {
    'onboarding.step': [
      stepPanel('fake-pack', 'step'),
      stepPanel('voice', 'step'),
      stepPanel('layouts', 'step'),
      stepPanel('shells', 'step'),
      stepPanel('lessons', 'step'),
      stepPanel('onboarding', 'step'),
      stepPanel('warden', 'step'),
    ],
  };
  return (
    <harness.Harness place="daemon">
      <WithSlotPanels slots={slots}>
        <Flow params={{}} />
      </WithSlotPanels>
    </harness.Harness>
  );
}

let view: Mounted | undefined;
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  pageClock?.restore();
  pageClock = null;
});
/** The page's timers are a manual clock here: no real time passes. */
const later = (ms: number): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      pageClock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
const settle = (): Promise<void> => later(20);

/** Walks the welcome page to the closing page, where the defaults host runs the step's own save. */
const walk = async (machine: Machine): Promise<void> => {
  view = await mount(setup(machine));
  await settle();
  await interact(() => view?.container.querySelector<HTMLElement>('[data-step-next]')?.click());
  for (let round = 0; round < 8; round += 1) await settle();
};
const row = (key: string): { ticked: boolean; words: string } | undefined => {
  const element = view?.container.querySelector(`[data-defaults-row="${key}"]`);
  if (element === null || element === undefined) return undefined;
  return {
    ticked: element.querySelector('[data-mark="done"]') !== null,
    words: element.querySelector('.fy-end__note')?.textContent ?? '',
  };
};

describe('closing rows with the real pages: the default words only after a save that really ran', () => {
  it('Layout on a fresh phone: the page has no save, so the row only says it was kept as it is (the default is not words-and-compact there)', async () => {
    world.viewport = 'phone';
    await walk(machineWith('layouts', 'layout', 'client'));
    expect(row('layouts.layout')).toEqual({ ticked: true, words: 'Kept as it is on this device.' });
  });

  it('Voice with dictation already on: nothing was written, so the row does not say "Off"', async () => {
    world.voiceWrites = [];
    world.voice = { ...DEFAULT_STT_SETTINGS, enabled: true, engine: 'browser' };
    await walk(machineWith('voice', 'voice', 'client'));
    expect(row('voice.voice')).toEqual({ ticked: true, words: 'Kept as it is on this device.' });
    expect(world.voiceWrites).toEqual([]);
  });

  it('Speed-ups with a key already saved: the row does not say "Off until you add a key."', async () => {
    world.voice = { ...DEFAULT_STT_SETTINGS, enabled: true, engine: 'parakeet-tdt-110m' };
    world.keys = { status: async () => ({ kind: 'saved', endsWith: 'zz' }) };
    await walk(machineWith('voice', 'speedups', 'daemon'));
    expect(row('voice.speedups')?.words).toBe('Kept as it is on this machine.');
  });

  it('a write that is answered after 11 seconds (the page gave up at 10): no tick, "Setup could not confirm this."', async () => {
    let release: () => void = () => undefined;
    wardenWorld({
      wait: new Promise<void>(resolve => {
        release = resolve;
      }),
    });
    await walk(machineWith('warden', 'warden', 'daemon'));
    await later(11_000);
    release();
    for (let round = 0; round < 6; round += 1) await settle();
    expect(row('warden.warden')).toEqual({ ticked: false, words: 'Setup could not confirm this.' });
  });

  // Which default is really written, for EVERY step the setup never asks (the machine's name is the shell's own page and needs a
  // whole shell; it registers its save in the same pass as `ready()`, the shape `DefaultWritePage` has in setup-flow.test.tsx). One that writes is recorded done only after the machine said it is written, however
  // late its page read what it needs; one that has nothing to write writes nothing and is live as it is.
  for (const [plugin, id, side, writes] of [
    ['warden', 'warden', 'daemon', true],
    ['lessons', 'lessons', 'daemon', false],
    ['shells', 'nix', 'daemon', false],
    ['voice', 'voice', 'client', false],
    ['voice', 'speedups', 'client', false],
    ['layouts', 'layout', 'client', false],
    ['onboarding', 'appearance', 'client', false],
  ] as const)
    it(`${plugin}.${id}: ${writes ? 'recorded done only after its default was written' : 'has nothing to write, and writes nothing'}`, async () => {
      let release: () => void = () => undefined;
      wardenWorld({
        readMs: 5,
        wait: new Promise<void>(resolve => {
          release = resolve;
        }),
      });
      world.voice = DEFAULT_STT_SETTINGS;
      world.voiceWrites = [];
      world.keys = { status: async () => ({ kind: 'none' }) };
      world.lessons = fakeLessonsDaemon();
      world.order = [];
      await walk(machineWith(plugin, id, side));
      const recorded = world.order.filter(entry => entry.startsWith('recorded')).slice(1);
      // The first record is the welcome page's own.
      expect(recorded).toEqual(writes || side === 'client' ? [] : ['recorded done']);
      release();
      for (let round = 0; round < 4; round += 1) await settle();
      expect(world.order.slice(1)).toEqual(
        writes ? ['written', 'recorded done'] : side === 'client' ? [] : ['recorded done'],
      );
      expect(world.voiceWrites).toEqual([]);
      expect(world.lessons.calls.filter(call => call.route.startsWith('PATCH'))).toEqual([]);
      // Speed-ups passes itself over while dictation is off, so it has no row; every other one is ticked.
      expect(row(`${plugin}.${id}`)?.ticked).toBe(id === 'speedups' ? undefined : true);
    });

  it('a real save that ran keeps the default words and the tick', async () => {
    wardenWorld();
    await walk(machineWith('warden', 'warden', 'daemon'));
    expect(world.patches.length).toBeGreaterThan(0);
    expect(row('warden.warden')).toEqual({
      ticked: true,
      words: 'Watches your ferrets with rules only: free, and no key needed.',
    });
  });
});
