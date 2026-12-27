/**
 * Settings › Runtimes, the LIST: a runtime that cannot start says why in one plain line under its name, from the same
 * `launch.reason` the runtime's own page and the pickers read — never a second rule, never a "ready" mark.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type MachineView,
  type RuntimeCatalog,
  RuntimeCatalogSchema,
  type RuntimeView,
  unsupportedHarnessSentence,
} from '../../../../../../contract/index.ts';
import { RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import { pickerAccount, runtimeUnavailableReason } from '../../../../../../app/lib/account-picker-catalog.ts';
import { interact, mount, must } from '../../../../support/dom.ts';
import { DATA, machine, READS, RUNTIMES, runtime, scripted } from '../account-support.ts';
import { live, offline } from './support-a.ts';

beforeEach(() => {
  window.history.pushState({}, '', '/d/d1/settings/runtimes/runtimes');
});

afterEach(() => {
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const catalog = (runtimes: readonly RuntimeView[]): RuntimeCatalog =>
  RuntimeCatalogSchema.parse({ ...RUNTIMES, runtimes });

const reads = (runtimes: readonly RuntimeView[]) => READS({ ...DATA, runtimes: catalog(runtimes) });

const broken = (name: string, reason: string, overrides: Partial<RuntimeView> = {}): RuntimeView =>
  runtime({ name, launch: { available: false, reason }, ...overrides });

const open = async (client: Parameters<typeof RuntimesTab>[0]['client']) => {
  const view = await mount(
    <RuntimesTab
      client={client}
      machineName="studio-mac"
      machine={machine()}
      online
      checking={false}
      onRetry={() => undefined}
    />,
  );
  await settle();
  return view;
};

describe('the one rule for why a runtime cannot start', () => {
  it('is the daemon’s launch reason, or the unsupported-harness sentence, and null for a runtime that can', () => {
    expect(runtimeUnavailableReason(runtime({ name: 'ok' }))).toBeNull();
    expect(runtimeUnavailableReason(broken('b', 'Profile Default does not exist'))).toBe(
      'Profile Default does not exist',
    );
    const odd = runtime({ name: 'odd', harness: 'gemini-cli' });
    expect(runtimeUnavailableReason(odd)).toBe(unsupportedHarnessSentence('gemini-cli'));
  });

  it('is exactly what the pickers carry as unavailableReason', () => {
    for (const item of [
      runtime({ name: 'ok' }),
      broken('b', 'Login claude-personal needs sign-in'),
      runtime({ name: 'odd', harness: 'gemini-cli' }),
    ])
      expect(runtimeUnavailableReason(item)).toBe(pickerAccount(item).unavailableReason);
  });
});

/** A runtime's row on the page of its agent: its one `AgentRow`. */
const agentRow = (container: ParentNode, name: string): Element =>
  must(container.querySelector(`[data-agent-row="${name}"]`), name);

/** The one line a row says about what stops it ("Signed out", "Not installed", a daemon reason), or null. */
const problemOf = (container: ParentNode, name: string): string | null =>
  agentRow(container, name).querySelector('.fy-agent-row__problem')?.textContent ?? null;

const rowNames = (container: ParentNode): string[] =>
  [...container.querySelectorAll('[data-agent-row]')].map(row => row.getAttribute('data-agent-row') ?? '');

/** Opens the page of one runtime, the way its Open link does. */
const openPageOf = async (client: Parameters<typeof RuntimesTab>[0]['client'], name: string, tools?: MachineView) => {
  window.location.hash = `#machines/studio-mac/runtimes/${name}`;
  const view = await mount(
    <RuntimesTab
      client={client}
      machineName="studio-mac"
      machine={tools ?? machine()}
      online
      checking={false}
      onRetry={() => undefined}
    />,
  );
  await settle();
  return view;
};

describe('Runtimes list: why a runtime cannot start', () => {
  const marks = (container: ParentNode): number => container.querySelectorAll('[data-status-shape]').length;

  it('says the reason in one line on the row, with an Open link to the runtime’s page, and no mark at all', async () => {
    const view = await open(
      scripted(reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')])),
    );
    expect(problemOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    const row = agentRow(view.container, 'claude-old');
    // The row has no switch of its own now: the switch is on the runtime's page.
    expect(row.querySelector('[data-disable-toggle]')).toBeNull();
    const links = row.querySelectorAll('a[data-runtime-row]');
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe('Open');
    expect(links[0]?.getAttribute('href')).toBe('#machines/studio-mac/runtimes/claude-old');
    expect(marks(view.container), 'no dot, no "Can’t start" word').toBe(0);
    expect(row.textContent).not.toContain('Ready');
    await view.unmount();
  });

  it('leaves a working runtime’s row with its model, and no reason, no mark; its switch is on its page', async () => {
    const routes = reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')]);
    const view = await open(scripted(routes));
    expect(problemOf(view.container, 'claude-default')).toBeNull();
    const row = agentRow(view.container, 'claude-default');
    expect(row.querySelector('.fy-agent-row__model')?.textContent).toEndWith('Sonnet 5.5');
    expect(marks(row)).toBe(0);
    await view.unmount();
    const page = await openPageOf(scripted(routes), 'claude-default');
    expect(page.container.querySelector('[data-disable-toggle]')?.getAttribute('aria-checked')).toBe('true');
    await page.unmount();
  });

  it('names a harness Runtimes cannot drive with the same sentence the pickers show', async () => {
    const view = await open(scripted(reads([runtime({ name: 'odd', harness: 'gemini-cli' })])));
    expect(problemOf(view.container, 'odd')).toBe(unsupportedHarnessSentence('gemini-cli'));
    await view.unmount();
  });

  it('gives every runtime that cannot start its own line, and keeps the ready ones quiet', async () => {
    const view = await open(
      scripted(
        reads([
          broken('a', 'Login claude-personal needs sign-in', {
            credential: { id: 'claude-signed-out', store: 'host', status: 'needs_sign_in' },
          }),
          runtime({ name: 'b' }),
          broken('c', 'Claude Code is not installed on this machine'),
          broken('d', 'Profile Old does not exist'),
        ]),
      ),
    );
    // A signed-out login says "Signed out" on its runtime's row, in the place of the daemon's longer sentence.
    expect(problemOf(view.container, 'a')).toBe('Signed out');
    expect(problemOf(view.container, 'b')).toBeNull();
    expect(problemOf(view.container, 'c')).toBe('Claude Code is not installed on this machine');
    expect(problemOf(view.container, 'd')).toBe('Profile Old does not exist');
    expect(view.container.querySelectorAll('.fy-agent-row__problem')).toHaveLength(3);
    await view.unmount();
  });

  it('says “Needs a key” on the row of a login that is a key, and its page has the one Add key that goes to the login', async () => {
    const routes = reads([
      broken('a', 'Add its key to launch', {
        credential: { id: 'claude-glm', store: 'environment', status: 'needs_sign_in' },
      }),
    ]);
    const view = await open(scripted(routes));
    expect(problemOf(view.container, 'a')).toBe('Needs a key');
    await view.unmount();
    const page = await openPageOf(scripted(routes), 'a');
    const help = page.container.querySelectorAll('[data-runtime-note="sign-in"] [data-runtime-sign-in]');
    expect(help).toHaveLength(1);
    expect(help[0]?.textContent).toBe('Add key');
    expect(help[0]?.getAttribute('href')).toContain('claude-glm');
    await page.unmount();
  });

  it('says “Signed out” on the row of a signed-out login, and its page has the one Sign in that goes to the login, not the tool’s own longer reason', async () => {
    const routes = reads([
      broken('a', 'Login claude-personal needs sign-in', {
        credential: { id: 'claude-personal', store: 'host', status: 'needs_sign_in' },
      }),
    ]);
    const view = await open(scripted(routes));
    const row = agentRow(view.container, 'a');
    expect(problemOf(view.container, 'a')).toBe('Signed out');
    expect(row.textContent).not.toContain('Login claude-personal needs sign-in');
    expect(marks(view.container)).toBe(0);
    await view.unmount();
    const page = await openPageOf(scripted(routes), 'a');
    const help = page.container.querySelectorAll('[data-runtime-note="sign-in"] [data-runtime-sign-in]');
    expect(help).toHaveLength(1);
    expect(help[0]?.textContent).toBe('Sign in');
    expect(help[0]?.getAttribute('href')).toContain('sign-ins');
    await page.unmount();
  });

  it('says “Not installed” on the row when the tool is not on the machine, and its page has the Install that acts', async () => {
    const routes = reads([
      runtime({ name: 'cx', harness: 'codex', credential: { id: 'codex', store: 'host', status: 'ready' } }),
    ]);
    const notHere = machine({ tools: [{ harness: 'codex', label: 'Codex', installed: false }] });
    const view = await mount(
      <RuntimesTab
        client={scripted(routes)}
        machineName="studio-mac"
        machine={notHere}
        online
        checking={false}
        onRetry={() => undefined}
      />,
    );
    await settle();
    expect(problemOf(view.container, 'cx')).toBe('Not installed');
    await view.unmount();
    const page = await openPageOf(scripted(routes), 'cx', notHere);
    expect(
      page.container.querySelector(
        '[data-runtime-note="missing"] [data-install-panel], [data-runtime-note="missing"] [data-install]',
      ),
    ).not.toBeNull();
    await page.unmount();
  });

  it('shows a switched-off runtime as “Switched off”, never a warning or Ready, with its switch on its page', async () => {
    const routes = reads([
      broken('off', 'off is switched off', { disabled: { source: 'runtime', reason: 'on hold' } }),
      runtime({ name: 'on' }),
    ]);
    const view = await open(scripted(routes));
    expect(problemOf(view.container, 'off')).toBe('Switched off');
    expect(agentRow(view.container, 'off').textContent).not.toContain('Ready');
    expect(marks(view.container)).toBe(0);
    // In the one list the switched-off one stands last.
    expect(rowNames(view.container)).toEqual(['on', 'off']);
    await view.unmount();
    const page = await openPageOf(scripted(routes), 'off');
    expect(page.container.querySelector('[data-disable-note]')).not.toBeNull();
    const toggle = must(page.container.querySelector('[data-disable-toggle]'), 'its switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.textContent).toBe('Off');
    await page.unmount();
  });

  it('lists every switched-off runtime last, each “Switched off” and with no reason for what else was wrong', async () => {
    const routes = reads([
      broken('off-old', 'Profile Old does not exist', {
        disabled: { source: 'runtime' },
        credential: { id: 'login-one', store: 'host', status: 'ready' },
      }),
      broken('off-in', 'Login claude-personal needs sign-in', {
        disabled: { source: 'runtime' },
        credential: { id: 'login-two', store: 'host', status: 'needs_sign_in' },
      }),
      runtime({ name: 'on' }),
    ]);
    const view = await open(scripted(routes));
    expect(view.container.querySelector('[data-fold]'), 'no fold: they are rows like the others').toBeNull();
    expect(rowNames(view.container)).toEqual(['on', 'off-old', 'off-in']);
    for (const name of ['off-old', 'off-in']) expect(problemOf(view.container, name)).toBe('Switched off');
    expect(marks(view.container)).toBe(0);
    await view.unmount();
    for (const name of ['off-old', 'off-in']) {
      const page = await openPageOf(scripted(routes), name);
      expect(page.container.querySelector('[data-disable-toggle]')?.getAttribute('aria-checked')).toBe('false');
      await page.unmount();
    }
  });

  it('wraps a long reason inside the row', async () => {
    const long = `Profile ${'very-long-profile-name-'.repeat(8)} does not exist`;
    const view = await open(scripted(reads([broken('long', long)])));
    const line = must(agentRow(view.container, 'long').querySelector('.fy-agent-row__problem'), 'reason');
    expect(line.textContent).toBe(long);
    expect(line.className).not.toContain('truncate');
    expect(line.className).not.toContain('whitespace-nowrap');
    // The wrapping is the stylesheet's, on the lines the reason sits in; the unit tier does not lay a page out, so read the rules.
    const css = readFileSync(join(import.meta.dir, '../../../../../../../../app/src/ui/agent-row.css'), 'utf8');
    const ruleOf = (selector: string): string =>
      css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)));
    for (const selector of ['.fy-agent-row__second', '.fy-agent-row__problem']) {
      expect(ruleOf(selector), selector).not.toContain('text-overflow: ellipsis');
      expect(ruleOf(selector), selector).not.toContain('white-space: nowrap');
    }
    expect(ruleOf('.fy-agent-row__second')).toContain('overflow-wrap: anywhere');
    await view.unmount();
  });

  it('says nothing while the runtimes are still being read', async () => {
    const view = await mount(
      <RuntimesTab
        client={{ call: () => new Promise<never>(() => undefined) }}
        machineName="studio-mac"
        machine={machine()}
        online
        checking={false}
        onRetry={() => undefined}
      />,
    );
    expect(view.container.querySelector('.fy-agent-row__problem')).toBeNull();
    expect(view.container.querySelector('[data-agent-row]')).toBeNull();
    await view.unmount();
  });

  it('says nothing for a runtime whose login is still being checked and can start', async () => {
    const view = await open(
      scripted(
        reads([runtime({ name: 'c', credential: { id: 'claude-personal', store: 'host', status: 'checking' } })]),
      ),
    );
    expect(problemOf(view.container, 'c')).toBeNull();
    expect(agentRow(view.container, 'c').querySelector('.fy-agent-row__model')).not.toBeNull();
    expect(view.container.querySelector('[data-status-shape]')).toBeNull();
    await view.unmount();
  });

  it('shows a read that failed as the one sentence and invents no reason', async () => {
    const view = await open(offline('no carrier'));
    expect(must(view.container.querySelector('[data-runtimes-failed]'), 'failed').textContent).toContain(
      'didn’t answer',
    );
    expect(view.container.querySelector('.fy-agent-row__problem')).toBeNull();
    await view.unmount();
  });

  it('keeps the last reasons it read beside the failed re-read, and the alert says it failed', async () => {
    let count = 0;
    const base = scripted({
      ...reads([broken('claude-old', 'Profile Old does not exist'), runtime({ name: 'ok' })]),
      'GET /v1/runtimes': () => {
        count += 1;
        return count === 1
          ? catalog([broken('claude-old', 'Profile Old does not exist'), runtime({ name: 'ok' })])
          : new Error('gone');
      },
    });
    const harness = live(base);
    const view = await open(harness.client);
    expect(problemOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    await interact(() => harness.emit('runtimes.changed', { runtimes: ['ok'], profiles: [], modelSets: [] }));
    await settle();
    expect(must(view.container.querySelector('[role="alert"]'), 'alert').textContent).toContain('didn’t answer');
    expect(problemOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    expect(problemOf(view.container, 'ok')).toBeNull();
    await view.unmount();
  });
});
