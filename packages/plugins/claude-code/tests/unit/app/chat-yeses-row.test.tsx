/** "May write in" in a ferret's details, and the longer yes on the request card: fixed fake data over a scripted client. */
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { afterEach, describe, expect, it } from 'bun:test';
import type { ClaudeCodeClient } from '../../../app/lib/client.ts';
import { requestOptionWords } from '../../../app/lib/permission-requests.ts';
import { ChatYesesRow, TAKEN_BACK } from '../../../app/views/chat-yeses-row.tsx';
import type { PermissionRequest } from '../../../contract/index.ts';

const scripted = (yeses: { id: string; folder: string }[] | Error) => {
  const calls: string[] = [];
  const listeners: ((payload: { ferret: string }) => void)[] = [];
  const state = { yeses, refuses: false };
  const client = {
    call: async (route: string, init: { params: { yesId?: string } }) => {
      calls.push(route.startsWith('DELETE') ? `take back ${init.params.yesId}` : 'read');
      if (route.startsWith('DELETE')) {
        if (state.refuses) throw new Error('This device may not do that.');
        state.yeses = Array.isArray(state.yeses) ? state.yeses.filter(({ id }) => id !== init.params.yesId) : [];
        return { taken: true };
      }
      if (state.yeses instanceof Error) throw state.yeses;
      return { yeses: state.yeses };
    },
    subscribe: (event: { name: string }, listener: never) => {
      if (event.name === FerretsChanged.name) listeners.push(listener);
      return () => undefined;
    },
  } as unknown as ClaudeCodeClient;
  return {
    client,
    calls,
    state,
    wake: (ferret: string) => {
      for (const each of listeners) each({ ferret });
    },
  };
};

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
};
const draw = async (client: ClaudeCodeClient): Promise<HTMLElement> => {
  view = await mount(<ChatYesesRow client={client} ferret="f1" />);
  await settle();
  return view.container;
};
const garden = { id: 'a', folder: '/home/sam/work/garden' };

describe('May write in', () => {
  it('names each project with its whole folder as the title, and draws nothing while there is none', async () => {
    const rig = scripted([]);
    const root = await draw(rig.client);
    expect(root.textContent).toBe('');
    rig.state.yeses = [garden, { id: 'b', folder: '/home/sam/work/seeds' }];
    rig.wake('another');
    await settle();
    expect(root.textContent).toBe('');
    rig.wake('f1');
    await settle();
    expect(root.querySelector('[data-info-row="May write in"]')?.textContent).toContain('garden, for this chat');
    expect([...root.querySelectorAll('[data-chat-yes]')].map(node => node.getAttribute('title'))).toEqual([
      '/home/sam/work/garden',
      '/home/sam/work/seeds',
    ]);
  });

  it('takes one back and says what that does', async () => {
    const rig = scripted([garden]);
    const root = await draw(rig.client);
    const button = must(root.querySelector('button'), 'Take back');
    expect(button.getAttribute('aria-label')).toBe('Take back: writing in garden');
    await interact(() => button.click());
    await settle();
    expect(rig.calls).toEqual(['read', 'take back a', 'read']);
    expect(root.querySelector('[data-chat-yes]')).toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toBe(TAKEN_BACK);
  });

  it('says why it could not, and keeps it; a daemon that cannot say has none', async () => {
    const rig = scripted([garden]);
    rig.state.refuses = true;
    const root = await draw(rig.client);
    await interact(() => must(root.querySelector('button'), 'Take back').click());
    await settle();
    expect(root.querySelector('[role="status"]')?.textContent).toBe('This device may not do that.');
    expect(root.querySelector('[data-chat-yes="a"]')).not.toBeNull();
    await view?.unmount();
    expect((await draw(scripted(new Error('no route')).client)).textContent).toBe('');
  });
});

it('the button says what the longer yes does and, under it, where; another program’s row keeps its own words', () => {
  const label = 'Allow in garden for this chat\nWriting in /home/sam/work/garden only';
  const request = (harness: string) => ({ harness, action: 'run' }) as PermissionRequest;
  const option = { number: 2, label, kind: 'allow-always' } as const;
  expect(requestOptionWords(request('ferretry-strict'), option)).toEqual({
    label: 'Allow in garden for this chat',
    secondary: 'Writing in /home/sam/work/garden only',
    harness: label,
  });
  expect(requestOptionWords(request('claude-code'), option)).toMatchObject({ label: 'Always allow', secondary: label });
});
