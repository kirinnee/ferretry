/** The way back from a drop, at the top of a dropped task's page, over the real store and client. Every name is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { boardTask, flush, laptop } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const ACT = 'POST /v1/board/tasks/:taskId';
const DROPPED = { dropped: { reason: 'Not this year', at: '2026-08-01T10:00:00.000Z' } };

const open = async (
  given: {
    readonly task?: object;
    readonly authority?: object;
    readonly unlock?: boolean;
    readonly act?: () => unknown;
  } = {},
) => {
  let now: Record<string, unknown> = { title: 'Bean tips', assignee: null, ...(given.task ?? DROPPED) };
  const sent: unknown[] = [];
  const client = {
    call: async (route: string, init?: { readonly body?: unknown }) => {
      if (route === 'GET /v1/board/tasks/:taskId') return { task: boardTask('F1', now) };
      if (route !== ACT) throw Object.assign(new Error('no such route'), { status: 404 });
      sent.push(init?.body);
      await given.act?.();
      now = { title: 'Bean tips', assignee: null };
      return { task: boardTask('F1', now) };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const place = {
    ...{ daemon: 'laptop', machine: 'Laptop', online: true, authorityOf: () => given.authority ?? { kind: 'open' } },
    press: async (act: () => Promise<unknown>) => (given.unlock === false ? undefined : await act()),
  };
  view = await mount(
    <WithViewPlace place={place as never}>
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={ferretNamer(new Map())}
        now={Date.parse('2026-08-01T10:00:00.000Z')}
        onClose={() => undefined}
        onNavigate={() => undefined}
        projectName={() => 'Garden'}
        store={boardRuntimeOf(client).store}
        taskId="F1"
      />
    </WithViewPlace>,
  );
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn += 1) await interact(() => flush());
  };
  await settle();
  const root = view.container;
  const button = (): HTMLButtonElement | null => root.querySelector('[data-bring-back] button');
  const press = async (): Promise<void> => {
    await interact(() => must(button(), 'the button').click());
    await settle();
  };
  return { root, sent, button, press };
};

describe('a dropped task on its page', () => {
  it('has one press that brings it back, and then nothing of the drop is left on it', async () => {
    const { root, sent, button, press } = await open();
    expect(root.querySelector('[data-state="dropped"]')?.textContent).toContain('Not this year');
    expect(button()?.textContent?.trim()).toBe('Bring back');
    await press();
    expect(sent).toEqual([{ action: 'bring-back' }]);
    expect(button()).toBeNull();
    expect(root.querySelector('[data-state="dropped"]')).toBeNull();
  });

  it('is there on no other task, and not for a device that may not', async () => {
    expect((await open({ task: {} })).button()).toBeNull();
    await view?.unmount();
    expect((await open({ authority: { kind: 'hidden' } })).button()).toBeNull();
  });

  it('says the words of a refusal, and takes a second press', async () => {
    let refuse = true;
    const { root, sent, button, press } = await open({
      act: () => {
        if (refuse) throw Object.assign(new Error('its waits would close a loop'), { status: 409 });
      },
    });
    await press();
    expect(root.querySelector('[data-bring-back] [role="alert"]')?.textContent).toContain('close a loop');
    refuse = false;
    await press();
    expect(sent).toHaveLength(2);
    expect(button()).toBeNull();
  });

  it('sends nothing when the unlock is put away, and one press is one request', async () => {
    const away = await open({ unlock: false });
    await away.press();
    expect(away.sent).toEqual([]);
    expect(away.root.querySelector('[role="alert"]')).toBeNull();
    await view?.unmount();

    let free = (): void => undefined;
    const held = new Promise<void>(done => {
      free = done;
    });
    const { sent, button, press } = await open({ act: async () => await held });
    await press();
    expect(button()?.disabled).toBe(true);
    await press();
    expect(sent).toHaveLength(1);
    await interact(() => free());
  });
});
