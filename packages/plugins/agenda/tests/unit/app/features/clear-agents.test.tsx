/**
 * "Clear all from agent ferrets": a button, a confirm that says how many asks it would dismiss (counted per machine with a dry
 * run), and a result that says how many it dismissed and which machines it could not reach.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount, must } from '@ferretry/app/testing';
import { ClearAgentsControl } from '../../../../app/features/agenda/clear-agents.tsx';
import type { ClearPort, ClearTarget } from '../../../../app/lib/agenda-clear-agents.ts';
import { DaemonResponseError } from '../../../../app/lib/agenda-call.ts';
import { daemonConnection, daemonId } from '../../../../app/lib/machine.ts';
import { click, spin } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const target = (id: string, name: string): ClearTarget => ({
  daemonId: daemonId(id),
  name,
  connection: daemonConnection({ daemonId: id }),
});
const HOME = target('home', 'Home');
const DESK = target('desk', 'Desk');

const portOf = (answer: (dry: boolean, name: string) => unknown, calls: string[] = []): ClearPort => ({
  clientFor: machine =>
    ({
      call: async (_route: string, init?: { body?: { dryRun?: boolean } }) => {
        const dry = init?.body?.dryRun === true;
        calls.push(`${machine.name} ${dry ? 'dry' : 'clear'}`);
        const said = answer(dry, machine.name);
        if (said instanceof Error) throw said;
        return said;
      },
    }) as never,
});

const draw = async (port: ClearPort, targets: readonly ClearTarget[] = [HOME]) => {
  mounted = await mount(<ClearAgentsControl port={port} targets={targets} />);
  return mounted.container;
};
const dialog = (root: ParentNode) => root.querySelector('[data-clear-dialog]');

describe('Clear all from agent ferrets', () => {
  it('counts first, says how many it would dismiss, then clears and says what it did', async () => {
    const calls: string[] = [];
    const root = await draw(portOf(() => ({ cleared: 3, ferrets: 2 }), calls));
    expect(dialog(root)).toBeNull();
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[data-clear-confirm]')?.textContent).toContain('Dismiss 3 asks from agent ferrets?');
    expect(calls).toEqual(['Home dry']);
    await click(root, '[data-clear-confirm-button]');
    await spin();
    expect(root.querySelector('[data-clear-result]')?.textContent).toContain('Dismissed 3 asks from 2 ferrets.');
    expect(calls).toEqual(['Home dry', 'Home clear']);
    await click(root, '[data-clear-close]');
    expect(dialog(root)).toBeNull();
  });

  it('says one ask and one ferret in the singular', async () => {
    const root = await draw(portOf(() => ({ cleared: 1, ferrets: 1 })));
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[data-clear-confirm]')?.textContent).toContain('Dismiss 1 ask from');
    await click(root, '[data-clear-confirm-button]');
    await spin();
    expect(root.querySelector('[data-clear-result]')?.textContent).toContain('Dismissed 1 ask from 1 ferret.');
  });

  it('has nothing to confirm when no agent ferret holds an ask', async () => {
    const root = await draw(portOf(() => ({ cleared: 0, ferrets: 0 })));
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[data-clear-confirm]')?.textContent).toContain('No open asks from agent ferrets.');
    expect(root.querySelector('[data-clear-confirm-button]')).toBeNull();
    await click(root, { text: 'Cancel' });
    expect(dialog(root)).toBeNull();
  });

  it('lists a machine it could not reach, in the count and in the result', async () => {
    const root = await draw(
      portOf((_dry, name) => (name === 'Desk' ? new Error('offline') : { cleared: 2, ferrets: 1 })),
      [HOME, DESK],
    );
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[data-clear-notes]')?.textContent).toContain('Desk could not be reached');
    await click(root, '[data-clear-confirm-button]');
    await spin();
    expect(root.querySelector('[data-clear-result] [data-clear-notes]')?.textContent).toContain(
      'Desk could not be reached',
    );
  });

  it('says the machine’s own sentence where this device only reads and chats, and offers no clear', async () => {
    const WORDS = 'This device can read and chat. Answer on another one, or at the computer.';
    const refusal = new DaemonResponseError(403, WORDS, 'grant_device_not_granted');
    const root = await draw(portOf(() => refusal));
    await click(root, '[data-agenda-clear-agents-button]');
    await spin();
    const text = root.querySelector('[data-clear-confirm]')?.textContent ?? '';
    expect(text).toContain(`Home: ${WORDS}`);
    expect(text).not.toContain('could not be reached');
    expect(text).not.toContain('No open asks');
    expect(root.querySelector('[data-clear-confirm-button]')).toBeNull();
  });

  it('treats a machine its port has no client for as unreachable', async () => {
    const root = await draw({ clientFor: () => undefined });
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[data-clear-notes]')?.textContent).toContain('Home could not be reached');
    expect(root.querySelector('[data-clear-confirm]')?.textContent).toContain('No open asks');
  });

  it('cannot be closed while it is counting or clearing, and closes on Escape or the scrim otherwise', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const slow: ClearPort = {
      clientFor: () =>
        ({
          call: async () => {
            await held;
            return { cleared: 1, ferrets: 1 };
          },
        }) as never,
    };
    const root = await draw(slow);
    await click(root, '[data-agenda-clear-agents-button]');
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Counting…');
    expect(must(root.querySelector<HTMLButtonElement>('[data-clear-close]'), 'close').disabled).toBe(true);
    release();
    await spin();
    await click(root, '[aria-label="Close clear confirmation"]');
    expect(dialog(root)).toBeNull();
    await click(root, '[data-agenda-clear-agents-button]');
    must(dialog(root), 'dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await spin();
    expect(dialog(root)).toBeNull();
  });

  it('shows a disabled Clearing… while the clear is on its way', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const port: ClearPort = {
      clientFor: () =>
        ({
          call: async (_route: string, init?: { body?: { dryRun?: boolean } }) => {
            if (init?.body?.dryRun !== true) await held;
            return { cleared: 1, ferrets: 1 };
          },
        }) as never,
    };
    const root = await draw(port);
    await click(root, '[data-agenda-clear-agents-button]');
    await click(root, '[data-clear-confirm-button]');
    expect([...root.querySelectorAll('button')].some(b => b.textContent === 'Clearing…' && b.disabled)).toBe(true);
    release();
    await spin();
    expect(root.querySelector('[data-clear-result]')).not.toBeNull();
  });
});
