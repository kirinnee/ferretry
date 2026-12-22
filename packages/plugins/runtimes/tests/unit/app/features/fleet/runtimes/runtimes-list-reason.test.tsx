/**
 * Settings › Runtimes, the LIST: a runtime that cannot start says why in one plain line under its name, from the same
 * `launch.reason` the runtime's own page and the pickers read — never a second rule, never a "ready" mark.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
      pollMs={5}
    />,
  );
  await settle();
  return view;
};

const card = (container: ParentNode, name: string): Element =>
  must(container.querySelector(`[data-runtime-card="${name}"]`), name);

const reasonOf = (container: ParentNode, name: string): string | null =>
  card(container, name).querySelector('[data-runtime-reason]')?.textContent ?? null;

const markOf = (container: ParentNode, name: string): Element =>
  must(card(container, name).querySelector('[data-runtime-row] [data-status-shape]'), `${name} mark`);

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
  it('says the reason in one line under the name, and the row is not marked Ready', async () => {
    const view = await open(
      scripted(reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')])),
    );
    expect(reasonOf(view.container, 'claude-old')).toBe('Profile Old does not exist');
    const mark = markOf(view.container, 'claude-old');
    expect(mark.textContent).not.toContain('Ready');
    expect(mark.textContent).toContain('Can’t start');
    // Shape and words, not colour alone: the mark is a different glyph and the reason is text.
    expect(mark.querySelector('svg')).not.toBeNull();
    await view.unmount();
  });

  it('leaves a working runtime’s row exactly as it was', async () => {
    const view = await open(
      scripted(reads([runtime({ name: 'claude-default' }), broken('claude-old', 'Profile Old does not exist')])),
    );
    expect(reasonOf(view.container, 'claude-default')).toBeNull();
    const mark = markOf(view.container, 'claude-default');
    expect(mark.getAttribute('data-status-shape')).toBe('ready');
    expect(mark.querySelector('svg')).toBeNull();
    await view.unmount();
  });

  it('names a harness Runtimes cannot drive with the same sentence the pickers show', async () => {
    const view = await open(scripted(reads([runtime({ name: 'odd', harness: 'gemini-cli' })])));
    expect(reasonOf(view.container, 'odd')).toBe(unsupportedHarnessSentence('gemini-cli'));
    await view.unmount();
  });

  it('gives every broken runtime its own line, and keeps the ready ones quiet', async () => {
    const view = await open(
      scripted(
        reads([
          broken('a', 'Login claude-personal needs sign-in', {
            credential: { id: 'claude-personal', store: 'host', status: 'needs_sign_in' },
          }),
          runtime({ name: 'b' }),
          broken('c', 'Claude Code is not installed on this machine'),
          broken('d', 'Profile Old does not exist'),
        ]),
      ),
    );
    expect(reasonOf(view.container, 'a')).toBe('Login claude-personal needs sign-in');
    expect(reasonOf(view.container, 'b')).toBeNull();
    expect(reasonOf(view.container, 'c')).toBe('Claude Code is not installed on this machine');
    expect(reasonOf(view.container, 'd')).toBe('Profile Old does not exist');
    expect(view.container.querySelectorAll('[data-runtime-reason]')).toHaveLength(3);
    await view.unmount();
  });

  it('keeps the “Needs sign-in” word on a signed-out row, with the reason beside it', async () => {
    const view = await open(
      scripted(
        reads([
          broken('a', 'Login claude-personal needs sign-in', {
            credential: { id: 'claude-personal', store: 'host', status: 'needs_sign_in' },
          }),
        ]),
      ),
    );
    expect(markOf(view.container, 'a').textContent).toContain('Needs sign-in');
    expect(reasonOf(view.container, 'a')).toBe('Login claude-personal needs sign-in');
    await view.unmount();
  });

  it('marks a switched-off runtime with a quiet “Off”, never the warning or Ready, and does not repeat its note', async () => {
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
    const mark = markOf(view.container, 'off');
    expect(mark.getAttribute('data-status-shape')).toBe('off');
    expect(mark.textContent).toBe('Off');
    expect(mark.querySelector('.sr-only')?.textContent).toBe('Off');
    expect(mark.className).toContain('text-muted');
    expect(mark.className).not.toContain('text-warn');
    await view.unmount();
  });

  it('keeps the quiet “Off” mark on a switched-off runtime that could not start for another reason too', async () => {
    const view = await open(
      scripted(
        reads([
          broken('off-old', 'Profile Old does not exist', { disabled: { source: 'runtime' } }),
          broken('off-in', 'Login claude-personal needs sign-in', {
            disabled: { source: 'runtime' },
            credential: { id: 'claude-personal', store: 'host', status: 'needs_sign_in' },
          }),
        ]),
      ),
    );
    for (const name of ['off-old', 'off-in']) {
      const mark = markOf(view.container, name);
      expect(mark.getAttribute('data-status-shape')).toBe('off');
      expect(mark.textContent).toBe('Off');
      expect(reasonOf(view.container, name)).toBeNull();
    }
    await view.unmount();
  });

  it('wraps a long reason inside the card', async () => {
    const long = `Profile ${'very-long-profile-name-'.repeat(8)} does not exist`;
    const view = await open(scripted(reads([broken('long', long)])));
    const line = must(card(view.container, 'long').querySelector('[data-runtime-reason]'), 'reason');
    expect(line.textContent).toBe(long);
    expect(line.className).toContain('[overflow-wrap:anywhere]');
    expect(line.className).not.toContain('truncate');
    expect(line.className).not.toContain('whitespace-nowrap');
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
    expect(markOf(view.container, 'c').getAttribute('data-status-shape')).toBe('checking');
    expect(markOf(view.container, 'c').querySelector('svg')).toBeNull();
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
