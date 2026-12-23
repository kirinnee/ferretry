/**
 * THE SPEC AND THE CARDS OF AN ITEM (slot `agenda.item-work`, `app/views/item-work.tsx`): the spec's text with its version and the Approve of the
 * task page (the same `approveSpec` call); a newer version while the owner reads is announced, never swapped in, and never approvable until it
 * is read; the cards are the task and its children in their lanes; an unknown or unreadable task is one sentence. Every name is invented.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent } from 'react';
import { specBytes, type TaskView } from '../../../contract/index.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { isItemWorkProps, itemWork } from '../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import manifest from '../../../manifest.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, flush, PROJECT, servedBoard } from './board-support.ts';
import { specState, specTask } from './work-detail-support.ts';

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const names = ferretNamer(new Map());
const V2 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA round lid.\n';
const V3 = '# Kettle\n\nBoils water fast.\n\n## Lid\n\nA square lid.\n';

const withSpec = (version: number, markdown: string): TaskView =>
  specTask({}, { spec: { version, bytes: specBytes(markdown), markdown } });

interface World {
  readonly store: DaemonBoardStore;
  readonly tasks: Map<string, TaskView>;
  readonly approvals: { readonly id: string; readonly version: number | undefined }[];
  readonly state: { current: Record<string, unknown> | null };
}

const world = (tasks: TaskView[], fail: Set<string> = new Set()): World => {
  const byId = new Map(tasks.map(task => [task.id, task] as const));
  const approvals: World['approvals'] = [];
  const state: World['state'] = { current: specState() };
  const port = fakePort({
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/x' }] as never,
    card: async (_daemon, id) => {
      if (fail.has(id)) throw new Error('the board is down');
      const found = byId.get(id);
      return found === undefined ? null : { card: found };
    },
    specState: async () => (state.current === null ? null : (state.current as never)),
    approveSpec: async (_daemon, id, version) => {
      approvals.push({ id, version });
      return { ok: true, value: {} as never } as never;
    },
    ...servedBoard(async () => boardAnswer([...byId.values()], { projectId: PROJECT })),
  });
  return { store: new DaemonBoardStore(port, fakeEnvironment()), tasks: byId, approvals, state };
};

const show = async (w: World, props: Record<string, unknown>): Promise<HTMLElement> => {
  const panel = itemWork({ store: w.store } as unknown as BoardRuntime, () => names) as FunctionComponent<PanelProps>;
  view = await mount(createElement(panel, { subject: 'A1', item: 'A1', stamp: 's1', ...props } as PanelProps));
  await interact(() => flush());
  await interact(() => flush());
  return view.container as HTMLElement;
};

const changed = (w: World, ...ids: string[]) =>
  interact(async () => {
    w.store.noteEvent(THIS_MACHINE.daemonId, { projectId: PROJECT, taskIds: ids });
    await flush();
    await flush();
  });

const approve = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.fy-work-approve button');

describe('the spec tab', () => {
  it('draws the version, the text and the Approve of the task page, which makes the same call with the version shown', async () => {
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(root.querySelector('[data-item-work="spec"]')?.textContent).toContain('version 2');
    expect(root.textContent).toContain('A round lid.');
    expect(approve(root)?.textContent).toContain('Approve version 2');
    await interact(() => approve(root)?.click());
    await settleUntil(
      () => w.approvals.length === 1,
      () => 'no press',
      interact,
    );
    expect(w.approvals).toEqual([{ id: 'F1', version: 2 }]);
  });

  it('draws no Approve when the daemon says this caller’s yes would not be taken', async () => {
    const w = world([withSpec(2, V2)]);
    w.state.current = specState({ canApprove: false, state: 'waiting-lead' });
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(root.textContent).toContain('A round lid.');
    expect(approve(root)).toBeNull();
  });

  it('says a newer version came, keeps the text under the owner’s finger and offers no Approve until they read it', async () => {
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(approve(root)).not.toBeNull();
    w.tasks.set('F1', withSpec(3, V3));
    w.state.current = specState({ version: 3 });
    await changed(w, 'F1');
    expect(root.querySelector('[data-newer="3"]')?.textContent).toContain('Version 3 came while you read version 2');
    expect(root.textContent).toContain('A round lid.');
    expect(root.textContent).not.toContain('A square lid.');
    expect(approve(root)).toBeNull();
    await interact(() => root.querySelector<HTMLButtonElement>('[data-newer] button')?.click());
    await interact(() => flush());
    expect(root.textContent).toContain('A square lid.');
    expect(root.querySelector('[data-newer]')).toBeNull();
    expect(approve(root)?.textContent).toContain('Approve version 3');
  });

  it('says a task with no spec has none, in one sentence', async () => {
    const w = world([boardTask('F1')]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(root.querySelector('[data-item-work-note="F1"]')?.textContent).toBe('&F1 has no spec yet.');
  });
});

describe('the cards tab', () => {
  it('draws the task and its children in their lanes', async () => {
    const w = world([
      boardTask('F1', { title: 'Kettle' }),
      boardTask('F2', { title: 'Lid', parent: { id: 'F1' }, laneId: 'built', lane: 'built' }),
    ]);
    const root = await show(w, { task: 'F1', kind: 'cards' });
    expect(root.querySelector('[data-embed-card="F1"]')).not.toBeNull();
    expect(root.querySelector('[data-embed-board="F1"]')?.textContent).toContain('Lid');
  });
});

describe('no task to show', () => {
  it('is one sentence for an unknown task, for a board that cannot be read, and for props it cannot read', async () => {
    const root = await show(world([]), { task: 'F9', kind: 'cards' });
    expect(root.querySelector('[data-item-work-note="F9"]')?.textContent).toContain('&F9 is not on this machine');
    await view?.unmount();
    const down = await show(world([boardTask('F9')], new Set(['F9'])), { task: 'F9', kind: 'spec' });
    expect(down.querySelector('[data-item-work-note="F9"]')?.textContent).toContain('The board could not be read');
    await view?.unmount();
    const none = await show(world([]), { task: '', kind: 'spec' });
    expect(none.textContent).toBe('');
  });

  it('reads the Agenda’s props and nothing else', () => {
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'spec', stamp: 's' })).toBe(true);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'notes', stamp: 's' })).toBe(false);
    expect(isItemWorkProps(null)).toBe(false);
  });
});

describe('the manifest', () => {
  it('offers a panel in the slot the Agenda names', () => {
    expect(manifest.ui.panels.some(panel => panel.slot === 'agenda.item-work' && panel.id === 'item-work')).toBe(true);
  });
});
