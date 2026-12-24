/**
 * The row the owner met, from the login's own card: Logins → a card → Remove, on a login a runtime still uses. The card is
 * drawn as the app draws it (`SignInsTab`, an export that was there before this change) inside the shell's slots. A stand-in
 * for the panel Runtimes fills (its own rows are in Runtimes' suite) is placed in `logins.remove-in-use`. Where the slot is
 * not filled, or on the old code, the card only says "Move it to another login first": THIS row is red there for the sentence
 * the owner saw, not for a missing module.
 */
import { ShellContext, type PlacedPanel, WithSlotPanels, noteClientDaemon } from '@ferretry/app/testing';
import { afterEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useContext, useMemo } from 'react';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';

const REFUSAL = '1 runtime still uses this login (main). Move it to another login first.';
const OPEN = { kind: 'open' } as const;

/** The shell the suite places the panels in, with the one thing a card of a daemon the shell issued reads: this device may configure. */
function Granted({ children }: { readonly children: ReactNode }) {
  const shell = useContext(ShellContext) as { runtime: object };
  const granted = useMemo(() => ({ ...shell, runtime: { ...shell.runtime, authority: () => OPEN } }), [shell]);
  return <ShellContext.Provider value={granted as never}>{children}</ShellContext.Provider>;
}

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  });
};

/** `reads`: what the list answers before the stage is refused, and (second) after it; an Error is a read that fails. */
const open = async (
  slots: Record<string, readonly PlacedPanel[]>,
  calls: Call[] = [],
  reads: readonly unknown[] = [loginList(login({ id: 'claude-you', usedBy: ['main'] }))],
) => {
  let staged = false;
  window.history.pushState({}, '', '/');
  const client = scripted(
    {
      'GET /v1/logins': () => {
        const answer = reads[staged ? Math.min(1, reads.length - 1) : 0];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      'GET /v1/grants': {
        capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }],
      },
      'POST /v1/logins/changes': () => {
        staged = true;
        throw new Error(REFUSAL);
      },
    },
    calls,
  );
  noteClientDaemon(client, 'box');
  const view = await mount(
    <WithSlotPanels slots={slots}>
      <Granted>
        <SignInsTab client={client} now={() => Date.parse('2026-11-01T10:00:00.000Z')} />
      </Granted>
    </WithSlotPanels>,
  );
  mounted.push(view);
  await settle();
  const wrap = must(view.container.querySelector('[data-login-card-wrap]'), 'the card');
  await interact(() => must(wrap.querySelector<HTMLElement>('[data-login-card-remove]'), 'Remove').click());
  await settle();
  return view;
};

/** What Runtimes' panel draws, in one line: the login it was handed, and a way on for the runtime. */
const standIn: PlacedPanel = {
  plugin: 'runtimes',
  id: 'remove-in-use',
  view: props => (
    <div data-remove-in-use-standin={String(props.loginId)}>
      <span data-standin-name="">{String(props.name)}</span>
      <button type="button" data-standin-keep="" onClick={() => (props.onKeep as () => void)()}>
        Keep it
      </button>
    </div>
  ),
};

describe('Remove on a login card while a runtime uses it', () => {
  it('hands the removal to the slot instead of only saying "Move it to another login first"', async () => {
    const view = await open({ 'logins.remove-in-use': [standIn] });
    const text = view.container.textContent ?? '';
    expect(text).not.toContain('Move it to another login first');
    const panel = must(view.container.querySelector('[data-remove-in-use-standin]'), 'the slot panel');
    expect(panel.getAttribute('data-remove-in-use-standin')).toBe('claude-you');
    expect(panel.querySelector('[data-standin-name]')?.textContent).not.toBe('');
  });

  it('keeps the card as it was while the slot is not filled: the refusal as the daemon said it, and Keep it', async () => {
    const view = await open({});
    const text = view.container.textContent ?? '';
    expect(text).toContain('Move it to another login first');
    expect(view.container.querySelector('[data-remove-in-use-standin]')).toBeNull();
  });

  it('Keep it in the slot puts the card back as it was', async () => {
    const view = await open({ 'logins.remove-in-use': [standIn] });
    await interact(() => must(view.container.querySelector<HTMLElement>('[data-standin-keep]'), 'Keep it').click());
    await settle();
    expect(view.container.querySelector('[data-remove-in-use-standin]')).toBeNull();
    expect(view.container.querySelector('[data-login-card-remove]')).not.toBeNull();
  });

  it('a login that read as free but is in use when the daemon refuses: the card reads it again and hands over', async () => {
    const view = await open(
      { 'logins.remove-in-use': [standIn] },
      [],
      [loginList(login({ id: 'claude-you', usedBy: [] })), loginList(login({ id: 'claude-you', usedBy: ['main'] }))],
    );
    expect(
      view.container.querySelector('[data-remove-in-use-standin]')?.getAttribute('data-remove-in-use-standin'),
    ).toBe('claude-you');
  });

  it('a refusal whose re-read fails stays the daemon’s sentence: never a hand-over, never "removed"', async () => {
    const view = await open(
      { 'logins.remove-in-use': [standIn] },
      [],
      [loginList(login({ id: 'claude-you', usedBy: [] })), new Error('daemon unreachable')],
    );
    expect(view.container.querySelector('[data-remove-in-use-standin]')).toBeNull();
    expect(view.container.textContent ?? '').toContain('Move it to another login first');
  });
});
