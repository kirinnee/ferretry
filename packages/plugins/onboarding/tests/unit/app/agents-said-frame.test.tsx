/**
 * "WHICH AI TOOLS" UNDER THE REAL FRAME: what the page throws as `SaidOnPage` must be on the screen, because the frame draws nothing for it.
 * The page is the real `AgentsPage` in the real `FlowPage`; a tool the machine could not check is ticked and Next is pressed. After the
 * look the person reads which tool could not be checked and what to do; the second press goes on.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
} from '@ferretry/app/testing';
import { AgentsPage } from '../../../app/features/agents/agents-page.tsx';
import type { Harness, Provider } from '../../../app/features/agents/agents-model.ts';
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

const open = async () => {
  const moves = { next: 0 };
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
      <AgentsPage
        step={host}
        readHarnesses={async () => [CLAUDE, CHECKING]}
        readProviders={async () => PROVIDERS}
        hosts={{}}
        recheckMs={600_000}
        lookMs={800}
        install={async () => undefined}
      />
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

  it('tick and Next in the same moment while the tool is still Checking: the person is never left with a silent page', async () => {
    const moves = await open();
    await interact(async () => {
      must(q<HTMLInputElement>('[data-choice="codex"] input'), 'codex').click();
      must(q<HTMLButtonElement>('[data-step-next]'), 'Next').click();
    });
    for (let step = 0; step < 8; step += 1) await settle(500);
    // Either the page went on, or the screen says why it did not.
    expect(moves.next > 0 || text().includes('Could not check whether Codex')).toBe(true);
  });
});
