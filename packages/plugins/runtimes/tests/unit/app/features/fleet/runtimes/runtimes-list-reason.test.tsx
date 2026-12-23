/**
 * Settings › Runtimes, the LIST: a runtime that cannot start says why in one plain line under its name, from the same
 * `launch.reason` the runtime's own page and the pickers read — never a second rule, never a "ready" mark.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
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

const card = (container: ParentNode, name: string): Element =>
  must(container.querySelector(`[data-runtime-card="${name}"]`), name);

const reasonOf = (container: ParentNode, name: string): string | null =>
  card(container, name).querySelector('[data-runtime-reason]')?.textContent ?? null;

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

describe('Runtimes list: why a runtime cannot start', () => {
  const marks = (container: ParentNode): number => container.querySelectorAll('[data-status-shape]').length;

  it('says the reason in one line under the name, with one button that helps, and no mark at all', async () => {
    const view = await open(
      scripted(reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')])),
    );
    expect(reasonOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    const row = card(view.container, 'claude-old');
    // The one button stands in place of the switch.
    expect(row.querySelector('[data-disable-toggle]')).toBeNull();
    const help = row.querySelectorAll('[data-runtime-help]');
    expect(help).toHaveLength(1);
    expect(help[0]?.textContent).toBe('See why');
    expect(help[0]?.getAttribute('href')).toBe('#machines/studio-mac/runtimes/claude-old');
    expect(marks(view.container), 'no dot, no "Can’t start" word').toBe(0);
    expect(row.textContent).not.toContain('Ready');
    await view.unmount();
  });

  it('leaves a working runtime’s row with its model and its switch, and no reason, no mark', async () => {
    const view = await open(
      scripted(reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')])),
    );
    expect(reasonOf(view.container, 'claude-default')).toBeNull();
    const row = card(view.container, 'claude-default');
    expect(row.querySelector('[data-runtime-details]')?.textContent).toEndWith('Sonnet 5.5');
    expect(row.querySelector('[data-disable-toggle]')?.getAttribute('aria-checked')).toBe('true');
    expect(row.querySelector('[data-runtime-help]')).toBeNull();
    expect(marks(row)).toBe(0);
    await view.unmount();
  });

  it('names a harness Runtimes cannot drive with the same sentence the pickers show', async () => {
    const view = await open(scripted(reads([runtime({ name: 'odd', harness: 'gemini-cli' })])));
    expect(reasonOf(view.container, 'odd')).toBe(unsupportedHarnessSentence('gemini-cli'));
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
    expect(reasonOf(view.container, 'a')).toBe('Signed out');
    expect(reasonOf(view.container, 'b')).toBeNull();
    expect(reasonOf(view.container, 'c')).toBe('Claude Code is not installed on this machine');
    expect(reasonOf(view.container, 'd')).toBe('Profile Old does not exist');
    expect(view.container.querySelectorAll('[data-runtime-reason]')).toHaveLength(3);
    await view.unmount();
  });

  it('says “Needs a key” on the row of a login that is a key, with the one Add key that goes to the login', async () => {
    const view = await open(
      scripted(
        reads([
          broken('a', 'Add its key to launch', {
            credential: { id: 'claude-glm', store: 'environment', status: 'needs_sign_in' },
          }),
        ]),
      ),
    );
    const help = card(view.container, 'a').querySelector('[data-runtime-help]');
    expect(reasonOf(view.container, 'a')).toBe('Needs a key');
    expect(help?.textContent).toBe('Add key');
    expect(help?.getAttribute('href')).toContain('claude-glm');
    await view.unmount();
  });

  it('says “Signed out” on the row of a signed-out login, with the one Sign in that goes to the login, and not the tool’s own longer reason', async () => {
    const view = await open(
      scripted(
        reads([
          broken('a', 'Login claude-personal needs sign-in', {
            credential: { id: 'claude-personal', store: 'host', status: 'needs_sign_in' },
          }),
        ]),
      ),
    );
    const row = card(view.container, 'a');
    expect(reasonOf(view.container, 'a')).toBe('Signed out');
    expect(row.textContent).not.toContain('Login claude-personal needs sign-in');
    expect(row.querySelectorAll('[data-runtime-help]')).toHaveLength(1);
    expect(row.querySelector('[data-runtime-help]')?.textContent).toBe('Sign in');
    expect(row.querySelector('[data-runtime-help]')?.getAttribute('data-runtime-help')).toBe('sign-in');
    expect(row.querySelector('[data-runtime-help]')?.getAttribute('href')).toContain('sign-ins');
    expect(marks(view.container)).toBe(0);
    await view.unmount();
  });

  it('says “Not installed” with the Install button when the tool is not on the machine, and no See why', async () => {
    const view = await mount(
      <RuntimesTab
        client={scripted(
          reads([
            runtime({ name: 'cx', harness: 'codex', credential: { id: 'codex', store: 'host', status: 'ready' } }),
          ]),
        )}
        machineName="studio-mac"
        machine={machine({ tools: [{ harness: 'codex', label: 'Codex', installed: false }] })}
        online
        checking={false}
        onRetry={() => undefined}
      />,
    );
    await settle();
    const row = card(view.container, 'cx');
    expect(reasonOf(view.container, 'cx')).toBe('Not installed');
    expect(row.querySelector('[data-runtime-help="look"]')).toBeNull();
    expect(row.querySelector('[data-install-harness], [data-install]')).not.toBeNull();
    await view.unmount();
  });

  it('shows a switched-off runtime by its switch, never a warning or Ready, and does not repeat its note', async () => {
    const view = await open(
      scripted(
        reads([
          broken('off', 'off is switched off', { disabled: { source: 'runtime', reason: 'on hold' } }),
          runtime({ name: 'on' }),
        ]),
      ),
    );
    expect(reasonOf(view.container, 'off')).toBeNull();
    expect(card(view.container, 'off').querySelector('[data-disable-note]')).not.toBeNull();
    const toggle = must(card(view.container, 'off').querySelector('[data-disable-toggle]'), 'its switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.textContent).toBe('Off');
    expect(card(view.container, 'off').querySelector('[data-runtime-help]')).toBeNull();
    expect(marks(view.container)).toBe(0);
    // In the one list the switched-off one stands last.
    const order = [...view.container.querySelectorAll('[data-runtime-card]')];
    expect(order.map(row => row.getAttribute('data-runtime-card'))).toEqual(['on', 'off']);
    await view.unmount();
  });

  it('lists every switched-off runtime last, with its own switch and no reason for what else was wrong', async () => {
    const view = await open(
      scripted(
        reads([
          broken('off-old', 'Profile Old does not exist', {
            disabled: { source: 'runtime' },
            credential: { id: 'login-one', store: 'host', status: 'ready' },
          }),
          broken('off-in', 'Login claude-personal needs sign-in', {
            disabled: { source: 'runtime' },
            credential: { id: 'login-two', store: 'host', status: 'needs_sign_in' },
          }),
          runtime({ name: 'on' }),
        ]),
      ),
    );
    expect(view.container.querySelector('[data-fold]'), 'no fold: they are rows like the others').toBeNull();
    expect(
      [...view.container.querySelectorAll('[data-runtime-card]')].map(row => row.getAttribute('data-runtime-card')),
    ).toEqual(['on', 'off-old', 'off-in']);
    for (const name of ['off-old', 'off-in']) {
      expect(card(view.container, name).querySelector('[data-disable-toggle]')?.getAttribute('aria-checked')).toBe(
        'false',
      );
      expect(reasonOf(view.container, name)).toBeNull();
    }
    expect(marks(view.container)).toBe(0);
    await view.unmount();
  });

  it('wraps a long reason inside the row', async () => {
    const long = `Profile ${'very-long-profile-name-'.repeat(8)} does not exist`;
    const view = await open(scripted(reads([broken('long', long)])));
    const line = must(card(view.container, 'long').querySelector('[data-runtime-reason]'), 'reason');
    expect(line.textContent).toBe(long);
    expect(line.className).not.toContain('truncate');
    expect(line.className).not.toContain('whitespace-nowrap');
    // The wrapping is the stylesheet's, on the line the reason sits in; the unit tier does not lay a page out, so read the rule.
    const css = readFileSync(
      join(import.meta.dir, '../../../../../../app/features/fleet/runtimes/runtime-list.css'),
      'utf8',
    );
    expect(css).not.toContain('text-overflow: ellipsis');
    expect(css).not.toContain('white-space: nowrap');
    expect(line.className).toContain('block');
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
    expect(view.container.querySelector('[data-runtime-reason]')).toBeNull();
    expect(view.container.querySelector('[data-runtime-card]')).toBeNull();
    await view.unmount();
  });

  it('says nothing for a runtime whose login is still being checked and can start', async () => {
    const view = await open(
      scripted(
        reads([runtime({ name: 'c', credential: { id: 'claude-personal', store: 'host', status: 'checking' } })]),
      ),
    );
    expect(reasonOf(view.container, 'c')).toBeNull();
    expect(card(view.container, 'c').querySelector('[data-runtime-details]')).not.toBeNull();
    expect(view.container.querySelector('[data-status-shape]')).toBeNull();
    await view.unmount();
  });

  it('shows a read that failed as the one sentence and invents no reason', async () => {
    const view = await open(offline('no carrier'));
    expect(must(view.container.querySelector('[data-runtimes-failed]'), 'failed').textContent).toContain(
      'didn’t answer',
    );
    expect(view.container.querySelector('[data-runtime-reason]')).toBeNull();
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
    expect(reasonOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    await interact(() => harness.emit('runtimes.changed', { runtimes: ['ok'], profiles: [], modelSets: [] }));
    await settle();
    expect(must(view.container.querySelector('[role="alert"]'), 'alert').textContent).toContain('didn’t answer');
    expect(reasonOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    expect(reasonOf(view.container, 'ok')).toBeNull();
    await view.unmount();
  });
});
