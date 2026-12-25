/**
 * THE SPEC AND THE CARDS OF AN ITEM (slot `agenda.item-work`, `app/views/item-work.tsx`): the spec's text with its version and the Approve of the
 * task page (the same `approveSpec` call, naming the task and version DRAWN); a newer version while the owner reads is announced, never swapped
 * in, and not approvable until read; a missed event, a new stamp and a refused yes all read again; the cards are the task and its children in
 * their lanes; an unknown or unreadable task is one sentence. Every name is invented.
 */

import { afterEach, describe, expect, it, jest } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil, WithViewPlace } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createElement, type FunctionComponent, type ReactElement } from 'react';
import { ROUNDS_STOPS, specBytes, type TaskView } from '../../../contract/index.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { APPROVE_SETTLE_MS, isItemWorkProps, itemWork } from '../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import manifest from '../../../manifest.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, flush, PROJECT, servedBoard } from './board-support.ts';
import { specState, specTask } from './work-detail-support.ts';

let view: Mounted | null = null;
ensureDom();
afterEach(async () => {
  await view?.unmount();
  view = null;
  localStorage.clear();
});

/** What this device last read of a task's spec on a machine, as the reader keeps it. */
const deviceRead = (daemon: string, task: string, read: { version: number; markdown: string }): void =>
  localStorage.setItem(`fy:board:item-work-spec:${daemon}:${task}`, JSON.stringify({ read, before: null }));

const names = ferretNamer(new Map());
const V1 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA round lid.\n\n## Handle\n\nWood.\n';
const V2 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA round lid.\n';
const V3 = '# Kettle\n\nBoils water fast.\n\n## Lid\n\nA square lid.\n';
const ACTOR = { kind: 'ferret', name: 'mvuc7tsf-0c3d50df', ferret: 'mvuc7tsf-0c3d50df' } as const;

/** A task at `version` with that text; a later version carries the `spec-written` event and touch time a real daemon adds. */
const withSpec = (version: number, markdown: string, id = 'F1'): TaskView =>
  specTask(
    { id, lastTouchedAt: `2026-08-01T09:0${version}:00.000Z` },
    { spec: { version, bytes: specBytes(markdown), markdown } },
    version > 2
      ? [
          {
            seq: 6,
            at: '2026-08-01T09:30:00.000Z',
            actor: ACTOR,
            type: 'spec-written',
            version,
            bytes: 40,
            approver: 'owner',
          },
        ]
      : [],
  );

interface World {
  readonly store: DaemonBoardStore;
  readonly environment: ReturnType<typeof fakeEnvironment>;
  readonly tasks: Map<string, TaskView>;
  readonly approvals: { readonly id: string; readonly version: number | undefined }[];
  readonly state: { current: Record<string, unknown> | null };
  /** What `approveSpec` answers: a refusal when set. */
  refuse: { current: boolean };
}

const world = (tasks: TaskView[], fail: Set<string> = new Set()): World => {
  const byId = new Map(tasks.map(task => [task.id, task] as const));
  const approvals: World['approvals'] = [];
  const state: World['state'] = { current: specState() };
  const refuse = { current: false };
  const environment = fakeEnvironment();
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
      return refuse.current
        ? ({
            ok: false,
            error: { status: 409, message: 'F1 holds spec version 3, not 2: read it again', boardCode: null },
          } as never)
        : ({ ok: true, value: {} as never } as never);
    },
    ...servedBoard(async () => boardAnswer([...byId.values()], { projectId: PROJECT })),
  });
  return { store: new DaemonBoardStore(port, environment), environment, tasks: byId, approvals, state, refuse };
};

// ONE component per world: a re-render with new props must keep the tab mounted, as the shell does.
const panels = new WeakMap<World, FunctionComponent<PanelProps>>();
const panelOf = (w: World): FunctionComponent<PanelProps> => {
  const known = panels.get(w);
  if (known !== undefined) return known;
  const made = itemWork({ store: w.store } as unknown as BoardRuntime, () => names) as FunctionComponent<PanelProps>;
  panels.set(w, made);
  return made;
};

/** What this device may change on the machine the view is drawn for: nothing known unless a row says. */
type Change = { readonly kind: string; readonly refusal?: string };

const element = (
  w: World,
  props: Record<string, unknown>,
  daemon = 'daemon/laptop',
  change: Change = { kind: 'unknown' },
): ReactElement =>
  createElement(
    WithViewPlace as never,
    { place: { daemon, machine: 'Durian', authority: () => change } },
    createElement(panelOf(w), { subject: 'A1', item: 'A1', stamp: 's1', ...props } as PanelProps),
  );

const show = async (
  w: World,
  props: Record<string, unknown>,
  daemon?: string,
  change?: Change,
): Promise<HTMLElement> => {
  view = await mount(element(w, props, daemon, change));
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

/** Lets the beat pass with no event at all: what a phone that slept and woke does. */
const beat = (w: World) =>
  interact(async () => {
    for (let round = 0; round < 3; round += 1) {
      w.environment.advance(120_000);
      w.environment.fire();
      await flush();
      await flush();
    }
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

  it('says beside Approve, for a make task only, that rounds have no money limit yet (as the task page and the agenda ask do)', async () => {
    const make = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(make.querySelector('.fy-work-approve__note')?.textContent).toBe(ROUNDS_STOPS);
    await view?.unmount();
    const findOut = specTask(
      { id: 'F1', lastTouchedAt: '2026-08-01T09:02:00.000Z' },
      { kind: 'find-out', spec: { version: 2, bytes: specBytes(V2), markdown: V2 } },
    );
    const other = await show(world([findOut]), { task: 'F1', kind: 'spec' });
    expect(approve(other)).not.toBeNull();
    expect(other.querySelector('.fy-work-approve__note')).toBeNull();
  });

  it('draws no Approve on a LIMITED device, one line instead (a real paired id, not the board’s own "this"), and keeps it for a full and an unknown one', async () => {
    const limited = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' }, 'fy_daemon_paired_1', {
      kind: 'refused',
      refusal: 'device-not-granted',
    });
    expect(approve(limited)).toBeNull();
    expect(limited.querySelector('[data-ask-limited]')?.textContent).toBe(
      'This device can read and chat. Answer on another one, or at the computer.',
    );
    expect(limited.textContent).toContain('A round lid.');
    await view?.unmount();
    const full = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' }, 'fy_daemon_paired_1', {
      kind: 'open',
    });
    expect(approve(full)).not.toBeNull();
    await view?.unmount();
    const unknown = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(approve(unknown)).not.toBeNull();
  });

  it('draws no Approve when the daemon says this caller’s yes would not be taken', async () => {
    const w = world([withSpec(2, V2)]);
    w.state.current = specState({ canApprove: false, state: 'waiting-lead' });
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(root.textContent).toContain('A round lid.');
    expect(approve(root)).toBeNull();
  });

  it('says a newer version came, keeps the text under the owner’s finger, offers no Approve until read, and holds Approve back a moment after', async () => {
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(approve(root)).not.toBeNull();
    w.tasks.set('F1', withSpec(3, V3));
    w.state.current = specState({ version: 3 });
    await changed(w, 'F1');
    expect(root.querySelector('[data-newer="3"]')?.textContent).toContain('Version 3 came while you read version 2');
    // The line is the LAST thing of the tab (sticky at the foot): it never meets the item's head and the Read button never stands where Approve stood.
    expect(root.querySelector('[data-item-work]')?.lastElementChild?.matches('[data-newer]')).toBe(true);
    expect(root.textContent).toContain('A round lid.');
    expect(root.textContent).not.toContain('A square lid.');
    expect(approve(root)).toBeNull();
    jest.useFakeTimers();
    try {
      await interact(() => root.querySelector<HTMLButtonElement>('[data-newer] button')?.click());
      await interact(() => flush());
      expect(root.textContent).toContain('A square lid.');
      expect(root.querySelector('[data-newer]')).toBeNull();
      // Its place stays empty for a moment, then the button is there for the version on screen.
      expect(approve(root)).toBeNull();
      expect(root.querySelector('[data-approve-waits]')).not.toBeNull();
      expect(document.activeElement?.matches('.fy-work-state')).toBe(true);
      await interact(async () => {
        jest.advanceTimersByTime(APPROVE_SETTLE_MS);
      });
      expect(approve(root)?.textContent).toContain('Approve version 3');
    } finally {
      jest.useRealTimers();
    }
  });

  it('announces a newer version after a MISSED event, once the beat passes', async () => {
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    w.tasks.set('F1', withSpec(3, V3));
    await beat(w);
    expect(root.querySelector('[data-newer="3"]')).not.toBeNull();
  });

  it('reads again on a new stamp, and after a refused yes, with no event and no beat', async () => {
    const w = world([withSpec(2, V2)]);
    w.refuse.current = true;
    const root = await show(w, { task: 'F1', kind: 'spec', stamp: 's1' });
    w.tasks.set('F1', withSpec(3, V3));
    await interact(() => approve(root)?.click());
    await settleUntil(
      () => root.querySelector('[data-newer="3"]') !== null,
      () => 'a refusal did not read again',
      interact,
    );
    expect(w.approvals).toEqual([{ id: 'F1', version: 2 }]);
    w.tasks.set('F1', withSpec(4, V3));
    await view?.render(element(w, { task: 'F1', kind: 'spec', stamp: 's2' }));
    await settleUntil(
      () => root.querySelector('[data-newer="4"]') !== null,
      () => 'a new stamp did not read again',
      interact,
    );
  });

  it('never draws the text of one task over the Approve of another when the tab changes task', async () => {
    const w = world([withSpec(1, '# One\n\nThe text of F1.\n', 'F1'), withSpec(1, '# Two\n\nThe text of F2.\n', 'F2')]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    // Something else on the page already holds F2, so its answer is ready at once when the tab changes.
    const hold = w.store.watchTask(THIS_MACHINE, 'F2', { beat: false });
    await interact(() => flush());
    w.state.current = specState({ task: { id: 'F2' }, version: 1 });
    await view?.render(element(w, { task: 'F2', kind: 'spec' }));
    await interact(() => flush());
    await interact(() => flush());
    expect(root.textContent).toContain('The text of F2.');
    expect(root.textContent).not.toContain('The text of F1.');
    expect(root.querySelector('[data-item-work="spec"]')?.getAttribute('data-task')).toBe('F2');
    await interact(() => approve(root)?.click());
    await settleUntil(
      () => w.approvals.length === 1,
      () => 'no press',
      interact,
    );
    expect(w.approvals).toEqual([{ id: 'F2', version: 1 }]);
    hold();
  });

  it('says nothing is known of earlier reads on a device that never read it, and what changed against the copy it did read', async () => {
    const first = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(first.querySelector('[data-first]')?.textContent).toBe('First time you read it on this device.');
    expect(first.textContent).not.toContain('Changed since');
    await view?.unmount();
    // This device last read version 1 here; version 2 is shown: the version just before.
    deviceRead('daemon/laptop', 'F1', { version: 1, markdown: V1 });
    const before = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    const line = before.querySelector('[data-since="1"]')?.textContent ?? '';
    expect(line).toContain('Changed since you last read it here (version 1)');
    expect(line).toContain('Handle (removed)');
    expect(line).not.toContain('not the version just before');
    await view?.unmount();
    // Version 3 is shown but version 1 is what was read here: the copy is not the version just before this one.
    deviceRead('daemon/laptop', 'F1', { version: 1, markdown: V2 });
    const skipped = await show(world([withSpec(3, V3)]), { task: 'F1', kind: 'spec' });
    expect(skipped.querySelector('[data-since="1"]')?.textContent).toContain('not the version just before this one');
    const marked = [...skipped.querySelectorAll('[data-change="changed"]')].map(node => node.textContent ?? '');
    expect(marked).toHaveLength(2);
    expect(marked.join(' ')).toContain('A square lid.');
  });

  it('says "first time" only the first time: the same version opened again says it was read here before', async () => {
    const first = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(first.querySelector('[data-first]')).not.toBeNull();
    await view?.unmount();
    const again = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(again.querySelector('[data-first]')).toBeNull();
    expect(again.querySelector('[data-again]')?.textContent).toBe('You read this version here before.');
    expect(again.textContent).not.toContain('First time');
  });

  it('says nothing about earlier reads where the device cannot keep them (no machine)', async () => {
    const w = world([withSpec(2, V2)]);
    view = await mount(
      createElement(panelOf(w), { subject: 'A1', item: 'A1', stamp: 's1', task: 'F1', kind: 'spec' } as PanelProps),
    );
    await interact(() => flush());
    await interact(() => flush());
    const root = view.container as HTMLElement;
    expect(root.textContent).toContain('A round lid.');
    expect(root.querySelector('[data-first], [data-again], [data-since]')).toBeNull();
  });

  it('keeps what one machine read apart from a task of the same id on another', async () => {
    deviceRead('daemon/desktop', 'F1', { version: 1, markdown: V1 });
    const root = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' }, 'daemon/laptop');
    expect(root.querySelector('[data-since]')).toBeNull();
    expect(root.querySelector('[data-first]')).not.toBeNull();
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
