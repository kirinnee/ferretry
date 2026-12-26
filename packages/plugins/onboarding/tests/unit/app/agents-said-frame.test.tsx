/**
 * "WHICH AI TOOLS" UNDER THE REAL FRAME: what the page throws as `SaidOnPage` must be on the screen, because the frame draws nothing for it.
 * The page is the real `AgentsPage` in the real `FlowPage`; a tool the machine could not check is ticked and Next is pressed. After the
 * look the person reads which tool could not be checked and what to do; the second press goes on.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useEffect, useState } from 'react';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
} from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import { AgentsPage, type InstallTarget } from '../../../app/features/agents/agents-page.tsx';
import type { Harness, HostTool, Provider } from '../../../app/features/agents/agents-model.ts';
import { FlowPage, type FlowPageProps } from '../../../app/features/setup-flow/page-frame.tsx';

ensureDom();

let view: Mounted | undefined;
let clock: ManualClock | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  clock?.restore();
  clock = null;
  await view?.unmount();
  view = undefined;
});

const CLAUDE: Harness = { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } };
/** The machine has said nothing about Codex yet (its fact is "Checking"), and never does in this test: a slow computer. */
const CHECKING: Harness = { key: 'codex', label: 'Codex' };
/** The registry already says Codex is not installed; whether the scan has brought its plan yet is the test's to decide. */
const MISSING: Harness = {
  key: 'codex',
  label: 'Codex',
  install: { found: false, reason: 'Codex is not on this computer' },
};
const PLAN: Readonly<Record<string, HostTool>> = {
  codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
} as never;
const PROVIDERS: readonly Provider[] = [{ id: 'alpha-ai', label: 'Alpha AI', harnesses: ['claude-code', 'codex'] }];

const settle = (ms = 30): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      clock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
const q = <T extends Element>(selector: string): T | null => view?.container.querySelector<T>(selector) ?? null;
const text = (): string => view?.container.textContent ?? '';

interface World {
  harnesses: readonly Harness[];
  hosts: Readonly<Record<string, HostTool>>;
  readonly listeners: Set<() => void>;
}
const world: World = { harnesses: [CLAUDE, CHECKING], hosts: {}, listeners: new Set() };
const change = (patch: Partial<Pick<World, 'harnesses' | 'hosts'>>): Promise<void> =>
  interact(async () => {
    Object.assign(world, patch);
    for (const listener of world.listeners) listener();
  });
/** The page with the world's current hosts, drawn again whenever the world changes (the scan bringing its plan). */
function Drawn({
  host,
  installs,
  planMs,
}: {
  host: StepHost;
  installs: (readonly InstallTarget[])[];
  planMs?: number;
}): ReactNode {
  const [, again] = useState(0);
  useEffect(() => {
    const listener = (): void => again(count => count + 1);
    world.listeners.add(listener);
    return () => void world.listeners.delete(listener);
  }, []);
  return (
    <AgentsPage
      step={host}
      readHarnesses={async () => world.harnesses}
      readProviders={async () => PROVIDERS}
      hosts={world.hosts}
      recheckMs={100}
      lookMs={800}
      {...(planMs === undefined ? {} : { planMs })}
      install={async targets => void installs.push(targets)}
    />
  );
}

const open = async (
  options: { planMs?: number; installs?: (readonly InstallTarget[])[]; harnesses?: readonly Harness[] } = {},
) => {
  const moves = { next: 0 };
  const installs = options.installs ?? [];
  world.harnesses = options.harnesses ?? [CLAUDE, CHECKING];
  world.hosts = {};
  const props: FlowPageProps = {
    step: {
      key: 'onboarding.agents',
      plugin: 'onboarding',
      id: 'agents',
      title: 'Which AI tools should your ferrets use?',
      phase: 'daemon',
      order: 3,
      appliesTo: [],
      onlyOn: [],
      stepHost: true,
    },
    daemon: 'fy_daemon_a',
    progress: {
      segments: [{ id: 'onboarding', label: 'This machine' }],
      current: 'onboarding',
      step: 1,
      of: 1,
      pages: true,
    },
    direction: 'forward',
    canBack: true,
    segment: () => ({}),
    remember: () => undefined,
    onDone: () => undefined,
    onSkip: () => undefined,
    onNotNeeded: () => undefined,
    onNext: () => {
      moves.next += 1;
    },
    onBack: () => undefined,
    onLater: () => undefined,
    render: host => (
      <Drawn host={host} installs={installs} {...(options.planMs === undefined ? {} : { planMs: options.planMs })} />
    ),
  };
  view = await mount(<FlowPage {...props} />);
  await settle(600);
  return moves;
};
const tick = (key: string) => interact(() => must(q<HTMLInputElement>(`[data-choice="${key}"] input`), key).click());
const pressNext = () => interact(() => must(q<HTMLButtonElement>('[data-step-next]'), 'Next').click());

describe('Which AI tools, under the real frame', () => {
  it('a tool that could not be checked: after the look the screen names it and says what to do, and the second Next goes on', async () => {
    const moves = await open();
    await tick('codex');
    await pressNext();
    for (let step = 0; step < 6; step += 1) await settle(500);
    expect(text()).toContain('Could not check whether Codex is on this computer');
    expect(text()).toContain('you can install it on the sign-in page');
    expect(moves.next).toBe(0);
    // The words stay while the person reads, also when another row is ticked meanwhile.
    await tick('claude-code');
    await settle(100);
    expect(text()).toContain('Could not check whether Codex is on this computer');
    await tick('claude-code');
    await pressNext();
    for (let step = 0; step < 6; step += 1) await settle(500);
    expect(moves.next).toBe(1);
  });

  describe('a ticked tool the registry says is missing, a moment before the scan brings its plan', () => {
    it('Next waits for the plan and installs once, and the page does not turn before the install ends', async () => {
      const installs: (readonly InstallTarget[])[] = [];
      const moves = await open({ installs });
      // Ticked while the tool is still Checking (a row without a plan cannot be ticked); then the registry says it is missing.
      await tick('codex');
      await change({ harnesses: [CLAUDE, MISSING] });
      await settle(600);
      await pressNext();
      await settle(300);
      expect(text()).toContain('Looking at how to install Codex');
      expect(moves.next).toBe(0);
      expect(installs).toEqual([]);
      // 600 ms after the fact the scan brings the plan.
      await settle(300);
      await change({ hosts: PLAN });
      for (let step = 0; step < 4; step += 1) await settle(500);
      expect(installs.map(run => run.map(target => target.harness.key))).toEqual([['codex']]);
      expect(moves.next).toBe(1);
    });

    it('the fact arrives while Next is already looking, and the plan 400 ms after it: the same, one request', async () => {
      const installs: (readonly InstallTarget[])[] = [];
      const moves = await open({ installs });
      await tick('codex');
      await pressNext();
      await settle(200);
      expect(text()).toContain('Looking at whether Codex is on this computer');
      await change({ harnesses: [CLAUDE, MISSING] });
      await settle(400);
      await change({ hosts: PLAN });
      for (let step = 0; step < 4; step += 1) await settle(500);
      expect(installs.map(run => run.map(target => target.harness.key))).toEqual([['codex']]);
      expect(moves.next).toBe(1);
    });

    it('a tool with no plan at all (by hand): words, then on after planMs, and no request', async () => {
      const installs: (readonly InstallTarget[])[] = [];
      const moves = await open({ installs, planMs: 1500 });
      await tick('codex');
      await change({ harnesses: [CLAUDE, MISSING] });
      await settle(600);
      await pressNext();
      await settle(600);
      expect(text()).toContain('Looking at how to install Codex');
      expect(moves.next).toBe(0);
      for (let step = 0; step < 6; step += 1) await settle(500);
      expect(installs).toEqual([]);
      expect(moves.next).toBe(1);
    });
  });
});
