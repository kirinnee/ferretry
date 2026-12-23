import { chooseStarting } from '../../../../support/select-box.ts';
import { afterEach, describe, expect, it } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import { type ReactNode, useState } from 'react';
import { DisableSwitch } from '../../../../../../app/features/fleet/shell/disable-switch.tsx';
import { useAccountChanges } from '../../../../../../app/features/fleet/shell/apply-change-panel.tsx';
import { RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import type { Disabled, RuntimeCatalog } from '../../../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../../../../support/dom.ts';
import {
  APPLIED,
  type Call,
  CHANGE_ID,
  LANDED_FILE,
  machine,
  machineWith,
  NOW,
  READS,
  ROLLBACK_INCOMPLETE,
  ROLLED_BACK,
  RUNTIMES,
  scripted,
  stagedFrom,
  UNRESTORED_PATH,
} from '../account-support.ts';

const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const MACHINE = 'GET /v1/runtimes/machine';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
  await settle();
};

const fill = async (field: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** The "Switch back on" box: pick the option whose label starts with `label`. */
const until = async (container: ParentNode, label: string): Promise<void> =>
  await chooseStarting(must(container.querySelector('[data-disable-until]'), 'until'), label);

const proposed = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === PROPOSE).map(call => (call.body as { change: unknown }).change);

const OFF = { reason: 'Spend limit reached', until: InstantSchema.parse('2026-11-01T00:00:00.000Z') };

const runtimesWith = (disabled: Readonly<Record<string, 'login' | 'runtime'>>): RuntimeCatalog => ({
  ...RUNTIMES,
  runtimes: RUNTIMES.runtimes.map(item =>
    item.name in disabled
      ? {
          ...item,
          disabled: { ...OFF, source: disabled[item.name] ?? 'runtime' },
          launch: { available: false as const, reason: `${item.name} is disabled.` },
        }
      : item,
  ),
});

const routes = (extra: Record<string, unknown> = {}) => ({
  ...READS(),
  [PROPOSE]: stagedFrom,
  [APPLY]: APPLIED,
  ...extra,
});

const switchOf = (container: ParentNode, name: string): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>(`[data-disable-switch="${name}"] [role="switch"]`), `switch ${name}`);

/** The switch the Logins list draws for a login, which Runtimes owns the part of: mounted on its own. */
function LoginSwitch({
  client,
  disabled,
  onChanged,
}: {
  readonly client: ReturnType<typeof scripted>;
  readonly disabled: Disabled | undefined;
  readonly onChanged: () => void;
}): ReactNode {
  const changes = useAccountChanges({ client });
  return (
    <DisableSwitch
      target={{ kind: 'login', id: 'codex' }}
      disabled={disabled}
      machineName="studio-mac"
      online
      changes={changes}
      onChanged={onChanged}
      now={() => NOW}
    />
  );
}

const openLogin = async (disabled?: Disabled, extra: Record<string, unknown> = {}, calls: Call[] = []) => {
  const reads: { count: number } = { count: 0 };
  function Host() {
    const [count, setCount] = useState(0);
    reads.count = count;
    return (
      <LoginSwitch
        client={scripted(routes(extra), calls)}
        disabled={disabled}
        onChanged={() => setCount(current => current + 1)}
      />
    );
  }
  const view = await mount(<Host />);
  mounted.push(view);
  await settle();
  return { view, reads };
};

const openRuntimes = async (hash: string, extra: Record<string, unknown> = {}, calls: Call[] = []) => {
  window.location.hash = hash;
  const view = await mount(
    <RuntimesTab
      client={scripted(routes(extra), calls)}
      machineName="studio-mac"
      machine={machine()}
      online
      checking={false}
      onRetry={() => undefined}
    />,
  );
  mounted.push(view);
  await settle();
  return view;
};

describe('the switch on a login', () => {
  it('should be on in the list, and ask for a reason and a length before switching off', async () => {
    // Arrange
    const calls: Call[] = [];
    const { view } = await openLogin(undefined, {}, calls);
    const toggle = switchOf(view.container, 'codex');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Act
    await click(toggle, 'switch');

    // Assert — nothing was sent: the form comes first.
    expect(proposed(calls)).toEqual([]);
    const form = must(view.container.querySelector('[data-disable-form]'), 'form');
    expect(form.textContent).toContain('Nothing is stopped');
    expect(form.textContent).toContain('move one onto another runtime from its page');
  });

  it('should send the reason and the end, then read the machine again', async () => {
    // Arrange
    const calls: Call[] = [];
    const { view, reads } = await openLogin(undefined, {}, calls);
    await click(switchOf(view.container, 'codex'), 'switch');

    // Act
    await fill(
      must(view.container.querySelector<HTMLInputElement>('[data-disable-reason]'), 'reason'),
      'Out of credit',
    );
    await until(view.container, 'Until a date');
    await fill(must(view.container.querySelector<HTMLInputElement>('[data-disable-date]'), 'date'), '2026-11-01');
    await click(view.container.querySelector('[data-disable-form] [data-change-submit]'), 'submit');

    // Assert
    expect(proposed(calls)).toEqual([
      { kind: 'credential.disable', id: 'codex', reason: 'Out of credit', until: '2026-11-01T00:00:00.000Z' },
    ]);
    expect(reads.count).toBeGreaterThan(0);
    expect(view.container.querySelector('[data-disable-form]')).toBeNull();
  });

  it('should hold the submit while the day is not after today', async () => {
    // Arrange
    const { view } = await openLogin();
    await click(switchOf(view.container, 'codex'), 'switch');

    // Act
    await until(view.container, 'Until a date');
    await fill(must(view.container.querySelector<HTMLInputElement>('[data-disable-date]'), 'date'), '2026-10-13');

    // Assert
    expect(must(view.container.querySelector('[data-disable-until-problem]'), 'problem').textContent).toBe(
      'Pick a day after today.',
    );
    expect(
      must(view.container.querySelector<HTMLButtonElement>('[data-disable-form] [data-change-submit]'), 'submit')
        .disabled,
    ).toBe(true);
  });

  it('should close the form on Cancel without sending anything', async () => {
    // Arrange
    const calls: Call[] = [];
    const { view } = await openLogin(undefined, {}, calls);
    await click(switchOf(view.container, 'codex'), 'switch');

    // Act
    await click(view.container.querySelector('[data-disable-cancel]'), 'cancel');

    // Assert
    expect(view.container.querySelector('[data-disable-form]')).toBeNull();
    expect(proposed(calls)).toEqual([]);
  });

  it('R3-M1: a rolled-back switch-off keeps the form open, names the file that stayed, and reads nothing again', async () => {
    // Arrange
    const { view, reads } = await openLogin(undefined, { [APPLY]: ROLLED_BACK });
    await click(switchOf(view.container, 'codex'), 'switch');
    await fill(
      must(view.container.querySelector<HTMLInputElement>('[data-disable-reason]'), 'reason'),
      'Out of credit',
    );

    // Act
    await click(view.container.querySelector('[data-disable-form] [data-change-submit]'), 'submit');

    // Assert
    const alert = must(view.container.querySelector('[data-disable-form] [data-change-refusal]'), 'alert');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toStartWith('This change was not applied: the fleet apply failed and was rolled back.');
    expect(alert.textContent).toContain(LANDED_FILE);
    expect(view.container.querySelector('[data-disable-form]')).not.toBeNull();
    expect(reads.count).toBe(0);
  });

  it('R3-M1: a rollback-incomplete switch-off keeps the form open and names the paths left partly changed', async () => {
    // Arrange
    const { view, reads } = await openLogin(undefined, { [APPLY]: ROLLBACK_INCOMPLETE });
    await click(switchOf(view.container, 'codex'), 'switch');
    await fill(
      must(view.container.querySelector<HTMLInputElement>('[data-disable-reason]'), 'reason'),
      'Out of credit',
    );

    // Act
    await click(view.container.querySelector('[data-disable-form] [data-change-submit]'), 'submit');

    // Assert
    const said = must(view.container.querySelector('[data-disable-form] [data-change-refusal]'), 'alert').textContent;
    expect(said).toContain('needs a look');
    expect(said).toContain(UNRESTORED_PATH);
    expect(view.container.querySelector('[data-disable-form]')).not.toBeNull();
    expect(reads.count).toBe(0);
  });

  it('R3-M1: a rolled-back switch-on says so where a refusal shows, and reads nothing again', async () => {
    // Arrange
    const { view, reads } = await openLogin({ ...OFF, source: 'login' }, { [APPLY]: ROLLED_BACK });

    // Act
    await click(switchOf(view.container, 'codex'), 'switch');

    // Assert
    expect(view.container.querySelector('[data-disable-error]')?.textContent).toContain(LANDED_FILE);
    expect(view.container.querySelector('[data-disable-error]')?.getAttribute('role')).toBe('alert');
    expect(reads.count).toBe(0);
  });

  it('should show a disabled login off, with its reason and end, and switch it on with one tap', async () => {
    // Arrange
    const calls: Call[] = [];
    const { view } = await openLogin({ ...OFF, source: 'login' }, {}, calls);
    const toggle = switchOf(view.container, 'codex');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(view.container.querySelector('[data-disable-headline]')?.textContent).toBe(
      'Off: new starts won’t use it; running ferrets keep going',
    );
    expect(view.container.querySelector('[data-disable-detail]')?.textContent).toBe(
      'Spend limit reached. Back on 1 Nov 2026.',
    );

    // Act
    await click(toggle, 'switch');

    // Assert — no form, no confirm: a single enable.
    expect(proposed(calls)).toEqual([{ kind: 'credential.enable', id: 'codex' }]);
  });

  it.skip('should also sit on the login’s own page … pending port: Logins draws the login page (GAP(logins))', () => {});

  it('should lock the switch, with the reason, when this device may not change the fleet', async () => {
    // Act
    const { view } = await openLogin(undefined, {
      [MACHINE]: machineWith({ mayApply: false, applyRefusal: 'not-granted' }),
    });

    // Assert
    expect(switchOf(view.container, 'codex').disabled).toBe(true);
    expect(view.container.querySelector('[data-disable-refused]')?.textContent).toStartWith(
      'The switch is locked here: ',
    );
  });

  it('should say why when a switch-on is refused', async () => {
    // Arrange
    const { view } = await openLogin({ ...OFF, source: 'login' }, { [PROPOSE]: new Error('nope') });

    // Act
    await click(switchOf(view.container, 'codex'), 'switch');

    // Assert
    expect(view.container.querySelector('[data-disable-error]')).not.toBeNull();
  });
});

describe('the inline switch in a card header', () => {
  it('should sit in the header row beside the runtime name, with no box, no helper while on and the state in a visible word (On)', async () => {
    // Act
    const view = await openRuntimes('#machines/studio-mac/runtimes');

    // Assert
    const card = must(view.container.querySelector('[data-runtime-card="claude-agent"]'), 'card');
    const toggle = switchOf(view.container, 'claude-agent');
    // The switch says the name the row shows, never the stored one.
    expect(toggle.getAttribute('aria-label')).toBe('Claude · personal, Agent work: on for new starts');
    // The state is a word you can see beside the track (g3-set-b): a bare shape was the complaint.
    expect(toggle.textContent).toBe('On');
    expect(card.querySelector('[data-disable-note]')).toBeNull();
    expect(card.textContent).not.toContain('New starts can use it.');
    const runtimeLink = must(card.querySelector('[data-runtime-row="claude-agent"]'), 'runtime link');
    const header = must(runtimeLink.parentElement, 'header row');
    expect(header.contains(toggle)).toBe(true);
    expect(header.contains(runtimeLink)).toBe(true);
  });

  it('should say an off runtime in a row as one muted note, and name the state in the label', async () => {
    // Act
    const view = await openRuntimes('#machines/studio-mac/runtimes', {
      'GET /v1/runtimes': runtimesWith({ 'claude-review': 'runtime' }),
    });

    // Assert
    expect(switchOf(view.container, 'claude-review').getAttribute('aria-label')).toBe(
      'Claude · personal, Review: off for new starts',
    );
    // A row says at most one line (here nothing was said, so only a hidden word for a screen reader); the long form is on the page.
    const note = must(
      view.container.querySelector('[data-runtime-card="claude-review"] [data-disable-note]'),
      'the note',
    );
    expect(note.textContent).toBe('Switched off');
    expect(note.querySelector('.sr-only')).not.toBeNull();
    expect(view.container.querySelector('[data-runtime-card="claude-review"] [data-disable-headline]')).toBeNull();
  });
});

describe('the switch on a runtime', () => {
  it('should switch its own block off and on from the list', async () => {
    // Arrange
    const calls: Call[] = [];
    const view = await openRuntimes(
      '#machines/studio-mac/runtimes',
      { 'GET /v1/runtimes': runtimesWith({ 'claude-review': 'runtime' }) },
      calls,
    );
    expect(switchOf(view.container, 'claude-review').getAttribute('aria-checked')).toBe('false');
    expect(
      view.container.querySelector('[data-runtime-card="claude-review"] [data-runtime-disabled-badge]'),
    ).toBeNull();

    // Act
    await click(switchOf(view.container, 'claude-review'), 'switch');

    // Assert
    expect(proposed(calls)).toEqual([{ kind: 'runtime.enable', name: 'claude-review' }]);
  });

  it('should ask first when switching off, and send a runtime change', async () => {
    // Arrange
    const calls: Call[] = [];
    const view = await openRuntimes('#machines/studio-mac/runtimes/claude-agent', {}, calls);
    await click(switchOf(view.container, 'claude-agent'), 'switch');

    // Act
    await until(view.container, 'For 1 week');
    await click(view.container.querySelector('[data-disable-form] [data-change-submit]'), 'submit');

    // Assert
    const [change] = proposed(calls) as { kind: string; name: string; until: string }[];
    expect(change?.kind).toBe('runtime.disable');
    expect(change?.name).toBe('claude-agent');
    expect(Date.parse(change?.until ?? '')).toBeGreaterThan(Date.now());
  });

  it('should leave a runtime held off by its login to that login, with a link to Logins', async () => {
    // Arrange
    window.history.pushState({}, '', '/d/d1/settings/runtimes/runtimes');
    const calls: Call[] = [];
    const view = await openRuntimes(
      '#machines/studio-mac/runtimes/claude-default',
      { 'GET /v1/runtimes': runtimesWith({ 'claude-default': 'login' }) },
      calls,
    );
    const toggle = switchOf(view.container, 'claude-default');

    // Assert
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.disabled).toBe(true);
    expect(view.container.querySelector('[data-disable-headline]')?.textContent).toBe(
      'Off because its login claude-personal is disabled',
    );
    const link = must(view.container.querySelector<HTMLAnchorElement>('[data-disable-login-link]'), 'link');
    expect(link.getAttribute('href')).toBe('/d/d1/settings/logins/logins#machines/studio-mac/sign-ins/claude-personal');
    expect(proposed(calls)).toEqual([]);
  });

  it('should show the launch button off, with the daemon’s own reason, while disabled', async () => {
    // Act
    const view = await openRuntimes('#machines/studio-mac/runtimes/claude-review', {
      'GET /v1/runtimes': runtimesWith({ 'claude-review': 'runtime' }),
    });

    // Assert
    const launch = must(view.container.querySelector<HTMLButtonElement>('[data-runtime-launch]'), 'launch');
    expect(launch.disabled).toBe(true);
    expect(launch.textContent).toBe('claude-review is disabled.');
  });
});
