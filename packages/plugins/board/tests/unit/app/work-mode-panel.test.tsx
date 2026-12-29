/** THE "WORK" SWITCH OF ONE FERRET: what it shows after a press, also when the answer cannot be read. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { createWorkModePanel } from '../../../app/views/work-mode-panel.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** A machine that switches when it is told to, and answers the press with `answer`. */
const machine = (answer: (enabled: boolean) => unknown) => {
  const state = { enabled: false, reads: 0, readable: true, held: undefined as Promise<void> | undefined };
  const call = async (key: string, init?: { readonly body?: { readonly enabled: boolean } }): Promise<unknown> => {
    if (key === 'GET /v1/ferrets') return [{ id: 'zoe' }];
    if (key === 'GET /v1/ferrets/:ferretId/work-mode') {
      state.reads += 1;
      await state.held;
      return state.readable
        ? { enabled: state.enabled, restartRequired: false, note: `Work is ${state.enabled ? 'on' : 'off'}.` }
        : { mode: 7 };
    }
    if (key !== 'PATCH /v1/ferrets/:ferretId/work-mode') throw new Error(`no ${key}`);
    state.enabled = init?.body?.enabled === true;
    return answer(state.enabled);
  };
  return { state, client: { call } as unknown as PluginClient };
};

const open = async (client: PluginClient): Promise<HTMLElement> => {
  const Panel = createWorkModePanel({ client, ferrets: async () => [{ id: 'zoe' }] } as unknown as BoardRuntime);
  mounted = await mount(<Panel {...({ subject: 'zoe' } as unknown as PanelProps)} />);
  await interact(() => undefined);
  return mounted.container;
};
const control = (root: HTMLElement) =>
  must(root.querySelector<HTMLInputElement>('[data-session-action-item="work"] input'), 'the switch');

describe('the Work switch says what is true after a press', () => {
  it('shows the daemon’s sentence and the new state', async () => {
    const { client, state } = machine(enabled => ({
      ferret: 'zoe',
      enabled,
      restartRequired: false,
      note: 'On from now.',
    }));
    const root = await open(client);
    expect(control(root).checked).toBe(false);
    await interact(() => control(root).click());
    expect(control(root).checked).toBe(true);
    expect(root.textContent).toContain('On from now.');
    expect(state.reads).toBe(1);
  });

  it('looks again after an answer it cannot read: it IS on, so it never says "not switched" and shows no raw list', async () => {
    const { client, state } = machine(() => ({ enabled: 'perhaps' }));
    const root = await open(client);
    await interact(() => control(root).click());
    expect(state.reads).toBe(2);
    expect(control(root).checked).toBe(true);
    expect(root.textContent).toContain('Work is on.');
    expect(root.textContent).not.toContain('not switched');
    expect(root.textContent).not.toContain('invalid_');
  });

  it('says that it is not sure when the second look cannot be read either, and leaves the switch as it stood', async () => {
    const { client, state } = machine(() => ({ enabled: 'perhaps' }));
    const root = await open(client);
    state.readable = false;
    await interact(() => control(root).click());
    expect(root.textContent).toContain('It is not sure whether Work was switched.');
    expect(control(root).checked).toBe(false);
  });

  it('says so when it could not be read, and looks again when asked', async () => {
    const { client, state } = machine(() => undefined);
    state.readable = false;
    state.enabled = true;
    const root = await open(client);
    const again = () => root.querySelector<HTMLButtonElement>('button');
    expect(control(root).disabled).toBe(true);
    expect(root.querySelector('label')?.textContent).toBe('WorkCould not read it');
    // While it reads the button stays, says that it works, and takes no second press.
    const held = Promise.withResolvers<void>();
    state.held = held.promise;
    await interact(() => must(again(), 'Try again').click());
    expect(again()?.getAttribute('aria-busy')).toBe('true');
    await interact(() => must(again(), 'Try again').click());
    await interact(() => held.resolve());
    expect([state.reads, control(root).disabled, again()?.getAttribute('aria-busy') ?? 'free']).toEqual([
      2,
      true,
      'free',
    ]);
    state.readable = true;
    await interact(() => must(again(), 'Try again').click());
    expect([control(root).disabled, control(root).checked]).toEqual([false, true]);
    expect(again()).toBeNull();
  });
});
