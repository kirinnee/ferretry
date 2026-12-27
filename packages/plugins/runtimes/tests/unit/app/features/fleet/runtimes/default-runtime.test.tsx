import { chooseStarting, closeBox, labelOf, openBox, optionsOpen, shownBy } from '../../../../support/select-box.ts';
import { afterEach, describe, expect, it } from 'bun:test';
import { UnsavedChangesGuard, useAskBeforeLeaving } from '@ferretry/app';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import { InstantSchema } from '@ferretry/std';
import type { MachineView, RuntimeCatalog } from '../../../../../../contract/index.ts';
import { RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  CREDENTIALS,
  credential,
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
import { chooseRuntimeAction, openRuntimePage, pageButton } from './runtime-menu-support.tsx';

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
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setImmediate(resolve));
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
      name: 'claude-acorn',
      credential: { id: 'claude-acorn', store: 'ferretry', label: 'acorn', status: 'ready' },
      disabled: { source: 'runtime', until: InstantSchema.parse('2026-11-04T00:00:00.000Z') },
    }),
    runtime({
      name: 'codex-sam',
      harness: 'codex',
      credential: { id: 'codex', store: 'host', status: 'ready' },
    }),
    runtime({
      name: 'claude-plain',
      credential: { id: 'claude-plain', store: 'ferretry', label: 'plain', status: 'ready' },
    }),
  ],
};

/** The machine's logins, with one of its own for the two runtimes that would otherwise share the first one's words. */
const LOGINS = LoginListSchema.parse({
  ...CREDENTIALS,
  logins: [
    ...CREDENTIALS.logins,
    credential({ id: 'claude-acorn', label: 'acorn' }),
    credential({ id: 'claude-plain', label: 'plain' }),
  ],
});

/** The words the select shows for each runtime above: its name, then its harness in brackets. */
const SHOWN = {
  default: 'Claude · personal (Claude Code)',
  work: 'Claude · work (Claude Code)',
  acorn: 'Claude · acorn (Claude Code)',
  sam: 'ChatGPT (Codex)',
  plain: 'Claude · plain (Claude Code)',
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
      'GET /v1/logins': LOGINS,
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

/** The box is drawn only while a pick waits: this is how a person gets one, through a row's ⋯ menu (Make default on Claude plain). */
const reach = async (view: { readonly container: ParentNode }): Promise<void> => {
  await chooseRuntimeAction(view.container, 'claude-plain', 'make-default');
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
  it('is drawn only while a pick waits, when no default is set, or when the machine has notices', async () => {
    const quiet = await open();
    expect(quiet.container.querySelector('[data-default-runtime]'), 'a default is set and nothing waits').toBeNull();
    expect(quiet.container.querySelector('[data-default-runtime-select]')).toBeNull();
    await reach(quiet);
    expect(quiet.container.querySelector('[data-default-runtime]'), 'a pick waits').not.toBeNull();
    await click(quiet.container, '[data-default-runtime-undo]');
    expect(quiet.container.querySelector('[data-default-runtime]'), 'Keep puts it away again').toBeNull();

    const none = await open({ machine: machine({ defaultRuntime: null }) });
    expect(none.container.querySelector('[data-default-runtime]'), 'no default is set').not.toBeNull();

    const noticed = await open({ machine: machine({ notices: ['The default runtime codex-gone does not exist.'] }) });
    expect(noticed.container.querySelector('[data-default-runtime]')).not.toBeNull();
    expect(noticed.container.querySelector('[data-default-runtime-notice]')?.textContent).toBe(
      'The default runtime codex-gone does not exist.',
    );
    expect(noticed.container.querySelector('[data-default-runtime-select] [role="combobox"]')).not.toBeNull();
  });

  it('names two runtimes of one login and one tool apart in its select, as the list does', async () => {
    const twin = runtime({ name: 'claude-review', profile: 'Review' });
    const twins: RuntimeCatalog = { format: 'present', runtimes: [runtime({ name: 'claude-default' }), twin] };
    const view = await open({ runtimes: twins, machine: machine({ defaultRuntime: null }) });
    const rows = await optionTexts(view.container);
    expect(new Set(rows).size, `two options that read alike: ${rows.join(' | ')}`).toBe(rows.length);
  });

  it('is one labelled row: a select of the runtimes, each by name and harness, the picked one’s state as a badge, and the hint', async () => {
    const view = await open();
    await reach(view);

    const control = must(view.container.querySelector('[data-default-runtime]'), 'control');
    expect(control.querySelector('h3')?.textContent).toBe('Default for new ferrets');
    expect(must(select(view.container).querySelector('[role="combobox"]'), 'the box').getAttribute('aria-label')).toBe(
      'Default for new ferrets',
    );
    expect(control.querySelector('[data-default-runtime-hint]')?.textContent).toBe('Used when nothing else is picked.');
    // The list's own order: the default, those that can start, those that need something, those switched off.
    expect(await optionTexts(view.container)).toEqual([SHOWN.default, SHOWN.sam, SHOWN.plain, SHOWN.work, SHOWN.acorn]);
    expect(shown(view.container), 'the pick waits in the box').toBe(SHOWN.plain);
  });

  it('marks a switched-off runtime in words and does not let it be picked, unless it is already the default', async () => {
    const view = await open();
    await reach(view);
    const off = async (container: ParentNode): Promise<string[]> => {
      await openBox(select(container));
      const rows = optionsOpen()
        .filter(option => option.getAttribute('aria-disabled') === 'true')
        .map(labelOf);
      await closeBox(select(container));
      return rows;
    };
    expect(await off(view.container)).toEqual([SHOWN.acorn]);

    // Its box is drawn by a notice here, so it shows the default itself and not a pick that waits.
    const held = await open({ machine: machine({ defaultRuntime: 'claude-acorn', notices: ['A note.'] }) });
    expect(await off(held.container)).toEqual([]);
    expect(shown(held.container)).toBe(SHOWN.acorn);
  });

  it('names a CLI that is not installed, in the picked runtime’s badge and not in its option', async () => {
    const view = await open({
      machine: machine({
        defaultRuntime: 'codex-sam',
        notices: ['A note.'],
        tools: [
          { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
          { harness: 'codex', label: 'Codex', installed: false },
        ],
      }),
    });

    expect(await optionTexts(view.container)).toContain(SHOWN.sam);
    expect(view.container.querySelector('[data-default-runtime-state]')?.textContent).toBe('Codex not installed');
  });

  it('is not shown while the machine has not answered', async () => {
    const view = await open({ machine: null });

    expect(view.container.querySelector('[data-default-runtime]')).toBeNull();
    expect(view.container.querySelector('.fy-agent-row__quiet')).toBeNull();
  });

  it('changing the select shows the apply panel, and saving writes only the default runtime', async () => {
    const calls: Call[] = [];
    const refreshes: string[] = [];
    const view = await open({ calls, refreshes });
    await reach(view);

    await choose(select(view.container), SHOWN.sam);

    expect(must(view.container.querySelector('[data-default-runtime-undo]'), 'keep').textContent).toBe(
      'Keep ' + SHOWN.default,
    );
    expect(must(view.container.querySelector('[data-change-submit]'), 'save').textContent).toBe('Save default runtime');
    await click(view.container, '[data-change-submit]');

    // The wire carries every machine setting together, so a change of the default can never clobber the rest.
    expect(machineChanges(calls)).toEqual([{ ...UNCHANGED_SETTINGS, defaultRuntime: 'codex-sam' }]);
    // limits.yaml owns agentControl: this save must never carry it (the daemon refused the whole change).
    expect(machineChanges(calls)[0]).not.toHaveProperty('agentControl');
    expect(refreshes).toEqual(['refresh']);
    expect(view.container.querySelector('[data-default-runtime-undo]')).toBeNull();
    expect(view.container.querySelector('[data-default-runtime]'), 'nothing waits any more').toBeNull();
  });

  it('an unsaved pick says "Unsaved changes", asks before leaving or reloading, and is quiet after Keep', async () => {
    const left: string[] = [];
    const view = await open({ left });
    expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
    expect(reloadAsks()).toBe(false);
    await reach(view);
    await choose(select(view.container), SHOWN.sam);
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
    await reach(view);
    await choose(select(view.container), SHOWN.sam);
    await click(view.container, '[data-change-submit]');
    expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('Keep puts the saved default back and sends nothing', async () => {
    const calls: Call[] = [];
    const view = await open({ calls });
    await reach(view);
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-default-runtime-undo]');

    expect(view.container.querySelector('[data-default-runtime]'), 'the box goes, the saved default stays').toBeNull();
    expect(view.container.querySelector('[data-change-apply]')).toBeNull();
    expect(view.container.querySelector('[data-agent-row="claude-default"] .fy-agent-row__quiet')).not.toBeNull();
    expect(machineChanges(calls)).toEqual([]);
  });

  it('a machine with no default shows "automatic", and Keep returns to it', async () => {
    const view = await open({ machine: machine({ defaultRuntime: null }) });

    expect((await optionTexts(view.container))[0]).toBe('automatic');
    expect(view.container.querySelector('.fy-agent-row__quiet')).toBeNull();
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
    await reach(view);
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
    await reach(view);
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
    await reach(view);
    await choose(select(view.container), SHOWN.work);

    await click(view.container, '[data-change-submit]');

    expect(must(view.container.querySelector('[data-change-refusal]'), 'refusal').textContent).toContain(
      'didn’t answer',
    );
    expect(shown(view.container)).toBe(SHOWN.work);
  });
});

describe('The Default word and Make default on the Runtimes page', () => {
  const quiet = (container: ParentNode): Element[] => [...container.querySelectorAll('.fy-agent-row__quiet')];

  it('says Default quietly on only the default runtime’s row', async () => {
    const view = await open();

    const words = quiet(view.container);
    expect(words).toHaveLength(1);
    expect(words[0]?.textContent).toBe('Default');
    expect(view.container.querySelector('[data-agent-row="claude-default"] .fy-agent-row__quiet')?.textContent).toBe(
      'Default',
    );
  });

  it('puts Default after the agent and account on the second line, and says it on no switched-off runtime', async () => {
    const view = await open();
    const row = (name: string) => must(view.container.querySelector<HTMLElement>(`[data-agent-row="${name}"]`), name);
    const word = must(row('claude-default').querySelector<HTMLElement>('.fy-agent-row__quiet'), 'Default');
    expect(word.textContent).toBe('Default');
    expect(word.parentElement?.className).toBe('fy-agent-row__second');
    expect(word.previousElementSibling?.textContent).toStartWith('Claude Code');
    // A switched-off runtime says Default nowhere: "Switched off" is all its row says, and its page says why.
    expect(row('claude-acorn').querySelector('.fy-agent-row__quiet')).toBeNull();
    expect(row('claude-acorn').querySelector('.fy-agent-row__problem')?.textContent).toBe('Switched off');
    expect(row('claude-acorn').textContent).not.toMatch(/disabled/i);
    // The off note is on the page of a switched-off runtime only.
    await openRuntimePage(view.container, 'claude-acorn');
    expect(view.container.querySelector('[data-disable-note]')).not.toBeNull();
  });

  it('puts the off note on the page of a switched-off runtime only', async () => {
    const view = await open();
    await openRuntimePage(view.container, 'claude-work');
    expect(view.container.querySelector('[data-disable-note]')).toBeNull();
  });

  it('offers Make default on the page of each non-default runtime, not on the default’s (it says so) or a switched-off one', async () => {
    const view = await open();

    for (const name of ['claude-default', 'claude-acorn']) {
      expect(await pageButton(view.container, name, 'make-default'), name).toBeNull();
      expect(view.container.querySelector('[data-runtime-default-badge]') !== null).toBe(name === 'claude-default');
      window.location.hash = '#machines/studio-mac/runtimes';
      await interact(() => window.dispatchEvent(new window.Event('hashchange')));
      await settle();
    }
    for (const name of ['claude-work', 'codex-sam', 'claude-plain']) {
      expect((await pageButton(view.container, name, 'make-default'))?.textContent, name).toContain('Make default');
      window.location.hash = '#machines/studio-mac/runtimes';
      await interact(() => window.dispatchEvent(new window.Event('hashchange')));
      await settle();
    }
  });

  it('keeps a row to two lines and one Open: every act is on the page, behind buttons named by aria-label', async () => {
    const view = await open();

    const row = must(view.container.querySelector('[data-agent-row="claude-work"]'), 'row');
    expect(row.querySelectorAll('button')).toHaveLength(0);
    expect(row.querySelectorAll('a')).toHaveLength(1);
    expect(row.querySelector('[data-runtime-actions], [data-runtime-rename], [data-runtime-remove]')).toBeNull();
    await openRuntimePage(view.container, 'claude-work');
    const buttons = view.container.querySelectorAll('[data-runtime-actions]');
    expect(buttons).toHaveLength(1);
    expect(view.container.querySelector('[data-runtime-rename]')?.getAttribute('aria-label')).toBe(
      'Rename Claude · work',
    );
    expect(view.container.querySelector('[data-runtime-remove]')?.getAttribute('aria-label')).toBe(
      'Remove Claude · work',
    );
  });

  it('Make default fills the select and shows the same apply panel; saving writes that runtime', async () => {
    const calls: Call[] = [];
    const view = await open({ calls });
    expect(view.container.querySelector('[data-default-runtime]')).toBeNull();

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

  it('is disabled, with the reason, on the page when this device may not change the fleet', async () => {
    const view = await open({
      machine: machine({ authority: { mayApply: false, applyRefusal: 'not-granted' } }),
    });

    for (const act of ['rename', 'remove'] as const) {
      const button = must(await pageButton(view.container, 'claude-work', act), act);
      expect(button.disabled, act).toBe(true);
      expect(button.title.length, act).toBeGreaterThan(0);
    }
    expect(view.container.querySelector('[data-runtime-actions-refused]')?.textContent?.length).toBeGreaterThan(0);
  });
});
