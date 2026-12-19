import { chooseStarting, closeBox, labelOf, openBox, optionsOpen, shownBy } from '../../../../support/select-box.ts';
import { afterEach, describe, expect, it } from 'bun:test';
import { UnsavedChangesGuard, useAskBeforeLeaving } from '@ferretry/app';
import { InstantSchema } from '@ferretry/std';
import type { MachineView, RuntimeCatalog } from '../../../../../../contract/index.ts';
import { RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  LANDED_FILE,
  machine,
  READS,
  ROLLBACK_INCOMPLETE,
  ROLLED_BACK,
  type Route,
  runtime,
  scripted,
  stagedFrom,
  UNRESTORED_PATH,
} from '../account-support.ts';
import { chooseRuntimeAction, menuButton, openRuntimeMenu } from './runtime-menu-support.tsx';

const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const COMMITTED = {
  outcome: 'applied',
  apply: {
    outcome: 'committed',
    result: { accountCount: 4, operationCount: 3, manifestPath: '/m.json', prunedWrappers: [], sharedHistory: [] },
  },
};

const mounted: Mounted[] = [];

afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const click = async (container: ParentNode, selector: string): Promise<void> => {
  const element = must(container.querySelector<HTMLElement>(selector), selector);
  await interact(() => element.click());
  await settle();
};

const choose = async (select: Element, value: string): Promise<void> => {
  await chooseStarting(select, value);
  await settle();
};

const AGENTS: RuntimeCatalog = {
  format: 'present',
  runtimes: [
    runtime({ name: 'claude-default' }),
    runtime({
      name: 'claude-work',
      credential: { id: 'claude-work', store: 'ferretry', label: 'work', status: 'needs_sign_in' },
    }),
    runtime({
      name: 'claude-atomi',
      disabled: { source: 'runtime', until: InstantSchema.parse('2026-11-04T00:00:00.000Z') },
    }),
    runtime({
      name: 'codex-kirin',
      harness: 'codex',
      credential: { id: 'codex', store: 'host', status: 'ready' },
    }),
    runtime({ name: 'claude-plain' }),
  ],
};

/** The words the select shows for each runtime above: the three on one terminal sign-in tell themselves apart by their stored name. */
const SHOWN = {
  default: 'Claude · signed in on this machine (personal) — claude-default',
  work: 'Claude · Claude.ai sign-in (work)',
  atomi: 'Claude · signed in on this machine (personal) — claude-atomi',
  kirin: 'Codex · signed in on this machine',
  plain: 'Claude · signed in on this machine (personal) — claude-plain',
} as const;

interface Options {
  readonly runtimes?: RuntimeCatalog;
  readonly machine?: MachineView | null;
  readonly routes?: Record<string, Route>;
  readonly calls?: Call[];
  readonly refreshes?: string[];
  /** Draw it inside the shell's unsaved-changes guard, with a Back button that leaves through it. */
  readonly left?: string[];
}

/** The shell's Back: it leaves through the guard. */
function Back({ onLeave }: { readonly onLeave: () => void }) {
  const leave = useAskBeforeLeaving();
  return (
    <button type="button" data-test-back="" onClick={() => leave(onLeave)}>
      Back
    </button>
  );
}

const reloadAsks = (): boolean => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const dialogButton = (name: string): HTMLElement =>
  must(
    [...document.body.querySelectorAll<HTMLElement>('button')].find(button => button.textContent === name),
    name,
  );

const open = async (options: Options = {}) => {
  const shown = options.machine === undefined ? machine() : options.machine;
  const client = scripted(
    {
      ...READS(),
      'GET /v1/runtimes': options.runtimes ?? AGENTS,
      ...(shown === null ? {} : { 'GET /v1/runtimes/machine': shown }),
      [PROPOSE]: stagedFrom,
      [APPLY]: COMMITTED,
      ...options.routes,
    },
    options.calls,
  );
  const tab = (
    <RuntimesTab
      client={client}
      machineName="studio-mac"
      machine={shown}
      online
      checking={false}
      onRetry={() => options.refreshes?.push('retry')}
      onRefresh={() => options.refreshes?.push('refresh')}
      pollMs={5}
    />
  );
  const { left } = options;
  const view = await mountView(
    left === undefined ? (
      tab
    ) : (
      <UnsavedChangesGuard>
        {tab}
        <Back onLeave={() => left.push('left')} />
      </UnsavedChangesGuard>
    ),
  );
  mounted.push(view);
  await settle();
  return view;
};

/** Every machine setting as the fixture machine holds it: what a save of the default carries beside the default. */
const UNCHANGED_SETTINGS = {
  kind: 'machine.settings',
  defaultRuntime: 'claude-default',
  browserPorts: 'random',
  browserFirewallFailure: 'warn',
  autoResume: true,
};

const select = (container: ParentNode): HTMLElement =>
  must(container.querySelector<HTMLElement>('[data-default-runtime-select]'), 'default runtime select');

/** The list's rows, read with the box open and then shut again. */
const optionTexts = async (container: ParentNode): Promise<string[]> => {
  await openBox(select(container));
  const rows = optionsOpen().map(labelOf);
  await closeBox(select(container));
  return rows;
};

/** What the box shows: "automatic" is the empty value. */
const shown = (container: ParentNode): string => shownBy(select(container));

const machineChanges = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === PROPOSE).map(call => (call.body as { change: unknown }).change);

describe('Default for new agents on the Runtimes tab', () => {
  it('is one labelled row: a select of the runtimes, each by name, the picked one’s state as a badge, and the hint', async () => {
    const view = await open();

    const control = must(view.container.querySelector('[data-default-runtime]'), 'control');
    expect(control.querySelector('h3')?.textContent).toBe('Default for new agents');
    expect(must(select(view.container).querySelector('[role="combobox"]'), 'the box').getAttribute('aria-label')).toBe(
      'Default for new agents',
    );
    expect(control.querySelector('[data-default-runtime-hint]')?.textContent).toBe(
      'Used when a start names no runtime.',
    );
    expect(await optionTexts(view.container)).toEqual([
      SHOWN.default,
      SHOWN.work,
      SHOWN.atomi,
      SHOWN.kirin,
      SHOWN.plain,
    ]);
    expect(shown(view.container)).toBe(SHOWN.default);
    expect(view.container.querySelector('[data-change-apply]')).toBeNull();
  });

  it('marks a switched-off runtime in words and does not let it be picked, unless it is already the default', async () => {
    const view = await open();
    const off = async (container: ParentNode): Promise<string[]> => {
      await openBox(select(container));
      const rows = optionsOpen()
        .filter(option => option.getAttribute('aria-disabled') === 'true')
        .map(labelOf);
      await closeBox(select(container));
      return rows;
    };
    expect(await off(view.container)).toEqual([SHOWN.atomi]);

    const held = await open({ machine: machine({ defaultRuntime: 'claude-atomi' }) });
    expect(await off(held.container)).toEqual([]);
    expect(shown(held.container)).toBe(SHOWN.atomi);
  });

  it('names a CLI that is not installed, in the picked runtime’s badge and not in its option', async () => {
    const view = await open({
      machine: machine({
        defaultRuntime: 'codex-kirin',
        tools: [
          { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
          { harness: 'codex', label: 'Codex', installed: false },
        ],
      }),
    });

    expect(await optionTexts(view.container)).toContain(SHOWN.kirin);
    expect(view.container.querySelector('[data-default-runtime-state]')?.textContent).toBe('Codex not installed');
  });

  it('is not shown while the machine has not answered', async () => {
    const view = await open({ machine: null });

    expect(view.container.querySelector('[data-default-runtime]')).toBeNull();
    expect(view.container.querySelector('[data-runtime-default-badge]')).toBeNull();
  });

  it('changing the select shows the apply panel, and saving writes only the default runtime', async () => {
    const calls: Call[] = [];
    const refreshes: string[] = [];
    const view = await open({ calls, refreshes });

    await choose(select(view.container), SHOWN.kirin);

    expect(must(view.container.querySelector('[data-default-runtime-undo]'), 'keep').textContent).toBe(
      'Keep ' + SHOWN.default,
    );
    expect(must(view.container.querySelector('[data-change-submit]'), 'save').textContent).toBe('Save default runtime');
    await click(view.container, '[data-change-submit]');

    // The wire carries every machine setting together, so a change of the default can never clobber the rest.
    expect(machineChanges(calls)).toEqual([{ ...UNCHANGED_SETTINGS, defaultRuntime: 'codex-kirin' }]);
    // limits.yaml owns agentControl: this save must never carry it (the daemon refused the whole change).
    expect(machineChanges(calls)[0]).not.toHaveProperty('agentControl');
    expect(refreshes).toEqual(['refresh']);
    expect(view.container.querySelector('[data-default-runtime-undo]')).toBeNull();
  });

  it('an unsaved pick says "Unsaved changes", asks before leaving or reloading, and is quiet after Keep', async () => {
    const left: string[] = [];
    const view = await open({ left });
    expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
    expect(reloadAsks()).toBe(false);
    await choose(select(view.container), SHOWN.kirin);
    expect(must(view.container.querySelector('[data-unsaved-hint]'), 'hint').textContent).toBe('Unsaved changes');
    expect(reloadAsks()).toBe(true);
    await click(view.container, '[data-test-back]');
    expect(document.body.textContent).toContain('Leave without saving?');
    await interact(() => dialogButton('Stay').click());
    expect(left).toEqual([]);
    await click(view.container, '[data-default-runtime-undo]');
    expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
    expect(reloadAsks()).toBe(false);
    await click(view.container, '[data-test-back]');
    expect(left).toEqual(['left']);
  });

  it('after Save the hint and the prompts are gone', async () => {
    const left: string[] = [];
    const view = await open({ left });
    await choose(select(view.container), SHOWN.kirin);
    await click(view.container, '[data-change-submit]');
    expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('Keep puts the select back and sends nothing', async () => {
    const calls: Call[] = [];
    const view = await open({ calls });
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-default-runtime-undo]');

    expect(shown(view.container)).toBe(SHOWN.default);
    expect(view.container.querySelector('[data-change-apply]')).toBeNull();
    expect(machineChanges(calls)).toEqual([]);
  });

  it('a machine with no default shows "automatic", and Keep returns to it', async () => {
    const view = await open({ machine: machine({ defaultRuntime: null }) });

    expect((await optionTexts(view.container))[0]).toBe('automatic');
    expect(view.container.querySelector('[data-runtime-default-badge]')).toBeNull();
    await choose(select(view.container), SHOWN.default);
    expect(must(view.container.querySelector('[data-default-runtime-undo]'), 'keep').textContent).toBe(
      'Keep automatic',
    );
    await click(view.container, '[data-default-runtime-undo]');
    expect(shown(view.container)).toBe('automatic');
  });

  it('R3-M1: a rolled-back save names the file that stayed, keeps the pick and does not refresh', async () => {
    const refreshes: string[] = [];
    const view = await open({ refreshes, routes: { [APPLY]: ROLLED_BACK } });
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-change-submit]');

    const alert = must(view.container.querySelector('[data-change-refusal]'), 'alert');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toStartWith('This change was not applied: the fleet apply failed and was rolled back.');
    expect(alert.textContent).toContain(LANDED_FILE);
    expect(shown(view.container)).toBe(SHOWN.work);
    expect(refreshes).toEqual([]);
  });

  it('R3-M1: a rollback-incomplete save names the paths left partly changed and does not refresh', async () => {
    const refreshes: string[] = [];
    const view = await open({ refreshes, routes: { [APPLY]: ROLLBACK_INCOMPLETE } });
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-change-submit]');

    const said = must(view.container.querySelector('[data-change-refusal]'), 'alert').textContent ?? '';
    expect(said).toContain('needs a look');
    expect(said).toContain(UNRESTORED_PATH);
    expect(said).toContain(LANDED_FILE);
    expect(shown(view.container)).toBe(SHOWN.work);
    expect(refreshes).toEqual([]);
  });

  it('a refused save says why and keeps the pick', async () => {
    const view = await open({ routes: { [PROPOSE]: new Error('unreachable') } });
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-change-submit]');

    expect(must(view.container.querySelector('[data-change-refusal]'), 'refusal').textContent).toContain(
      'didn’t answer',
    );
    expect(shown(view.container)).toBe(SHOWN.work);
  });
});

describe('The Default badge and Make default on the runtimes list', () => {
  it('badges only the default runtime’s row', async () => {
    const view = await open();

    const badges = [...view.container.querySelectorAll('[data-runtime-default-badge]')];
    expect(badges).toHaveLength(1);
    expect(badges[0]?.textContent).toBe('Default');
    expect(
      view.container.querySelector('[data-runtime-card="claude-default"] [data-runtime-default-badge]'),
    ).not.toBeNull();
  });

  it('puts the Default badge after the name, wrapping under it instead of cutting it, and badges no switched-off runtime', async () => {
    const view = await open();
    const card = (name: string) =>
      must(view.container.querySelector<HTMLElement>(`[data-runtime-card="${name}"]`), name);
    const badgesOn = (name: string, badge: string): HTMLElement => {
      const element = must(card(name).querySelector<HTMLElement>(`[${badge}]`), badge);
      const nameRow = must(card(name).querySelector<HTMLElement>('[data-runtime-name]'), 'name').parentElement;
      // The badge shares the name's own row, and follows it.
      expect(element.parentElement).toBe(nameRow);
      expect(nameRow?.firstElementChild?.hasAttribute('data-runtime-name')).toBe(true);
      expect(nameRow?.hasAttribute('data-runtime-name-row')).toBe(true);
      expect(nameRow?.className).toContain('flex-wrap');
      return element;
    };
    expect(badgesOn('claude-default', 'data-runtime-default-badge').textContent).toBe('Default');
    // A runtime has no autonomous/interactive property, so nothing is badged for it.
    expect(view.container.querySelector('[data-runtime-kind-badge]')).toBeNull();
    // A switched-off runtime carries no badge: the off switch and the off note already say it.
    expect(card('claude-atomi').querySelector('[data-runtime-disabled-badge]')).toBeNull();
    expect(card('claude-atomi').textContent).not.toMatch(/disabled/i);
    // The badge wraps under the name before the name is ever cut: the name never shrinks or truncates.
    for (const runtime of ['claude-default', 'claude-atomi', 'claude-plain']) {
      const name = must(card(runtime).querySelector('[data-runtime-name]'), 'name');
      expect(name.className).toContain('shrink-0');
      expect(name.className).toContain('max-w-full');
      expect(name.className).toContain('break-words');
      expect(name.className).not.toContain('truncate');
      expect(name.className).not.toContain('ellipsis');
    }
    expect(card('claude-default').querySelector('[data-runtime-default-badge]')?.className).toContain('shrink-0');
    // The details wrap inside the panel (never cut, never wider than it), and stay whole in their tooltip.
    const details = must(card('claude-default').querySelector<HTMLElement>('[data-runtime-details]'), 'details');
    expect(details.className).toContain('[overflow-wrap:anywhere]');
    expect(details.className).not.toContain('truncate');
    expect(details.getAttribute('title')).toBe(details.textContent ?? '');
    // The off note appears only for a switched-off runtime.
    expect(card('claude-work').querySelector('[data-disable-note]')).toBeNull();
    expect(card('claude-atomi').querySelector('[data-disable-note]')).not.toBeNull();
  });

  it('offers Make default in the ⋯ menu of each non-default runtime, not on the default or a switched-off one', async () => {
    const view = await open();

    for (const name of ['claude-default', 'claude-atomi'])
      expect((await openRuntimeMenu(view.container, name)).has('make-default')).toBe(false);
    for (const name of ['claude-work', 'codex-kirin', 'claude-plain'])
      expect((await openRuntimeMenu(view.container, name)).get('make-default')?.textContent).toContain('Make default');
  });

  it('keeps every action behind one ⋯ button named by aria-label, so a card stays two lines', async () => {
    const view = await open();

    const card = must(view.container.querySelector('[data-runtime-card="claude-work"]'), 'card');
    const buttons = card.querySelectorAll('[data-runtime-actions]');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute('aria-label')).toBe('Actions for claude-work');
    expect(card.querySelector('[data-runtime-rename], [data-runtime-remove], [data-runtime-make-default]')).toBeNull();
  });

  it('Make default fills the select and shows the same apply panel; saving writes that runtime', async () => {
    const calls: Call[] = [];
    const view = await open({ calls });

    await chooseRuntimeAction(view.container, 'claude-work', 'make-default');

    expect(shown(view.container)).toBe(SHOWN.work);
    expect(must(view.container.querySelector('[data-default-runtime-undo]'), 'keep').textContent).toBe(
      'Keep ' + SHOWN.default,
    );
    await click(view.container, '[data-change-submit]');
    expect(machineChanges(calls)).toEqual([
      expect.objectContaining({ kind: 'machine.settings', defaultRuntime: 'claude-work' }),
    ]);
  });

  it('is disabled, with the reason, when this device may not change the fleet', async () => {
    const view = await open({
      machine: machine({ authority: { mayApply: false, applyRefusal: 'not-granted' } }),
    });

    const button = menuButton(view.container, 'claude-work');
    expect(button.disabled).toBe(true);
    expect(button.title.length).toBeGreaterThan(0);
  });
});
