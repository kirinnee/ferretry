/**
 * THE SPEC AND THE CARDS OF AN ITEM (slot `agenda.item-work`, `app/views/item-work.tsx`): the spec's text with its version and the Approve of the
 * task page (the same `approveSpec` call, naming the task and version DRAWN); a newer version while the owner reads is announced, never swapped
 * in, and not approvable until read; a missed event, a new stamp and a refused yes all read again; the cards are the task and its children in
 * their lanes; an unknown or unreadable task is one sentence. Every name is invented.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { COMING_DRAWING_ATTRIBUTE, PENDING_PROSE_ATTRIBUTE } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, settleUntil, WithViewPlace } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { createElement, type FunctionComponent, type ReactElement } from 'react';
import { ROUNDS_STOPS, specBytes, type TaskStartState, type TaskView } from '../../../contract/index.ts';
import { END_SEEN_MS } from '../../../app/hooks/use-end-seen.ts';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { isItemWorkProps, itemWork } from '../../../app/views/item-work.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { APPROVE_SETTLE_MS } from '../../../app/views/spec-document.tsx';
import manifest from '../../../manifest.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, flush, PROJECT, servedBoard } from './board-support.ts';
import { specState, specTask, withoutSight } from './work-detail-support.ts';

let view: Mounted | null = null;
ensureDom();
let sightBack: () => void = () => undefined;
beforeEach(() => {
  sightBack = withoutSight();
});
afterEach(async () => {
  sightBack();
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
  /** What the owner's yes meets (`GET .../start`). */
  readonly start: { current: TaskStartState };
  /** What `approveSpec` answers: a refusal when set. */
  refuse: { current: boolean };
}

const world = (tasks: TaskView[], fail: Set<string> = new Set(), designed?: string): World => {
  const byId = new Map(tasks.map(task => [task.id, task] as const));
  const approvals: World['approvals'] = [];
  const state: World['state'] = { current: specState() };
  const refuse = { current: false };
  const start: World['start'] = { current: { state: 'yes' } };
  const environment = fakeEnvironment();
  const port = fakePort({
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/x' }] as never,
    card: async (_daemon, id) => {
      if (fail.has(id)) throw new Error('the board is down');
      const found = byId.get(id);
      return found === undefined ? null : { card: found };
    },
    designOf: async (_daemon, id) => (id === designed ? ({ task: id, version: 1 } as never) : null),
    startState: async () => start.current,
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
  return { store: new DaemonBoardStore(port, environment), environment, tasks: byId, approvals, state, start, refuse };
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

const element = (w: World, props: Record<string, unknown>, daemon = 'daemon/laptop'): ReactElement =>
  createElement(
    WithViewPlace as never,
    { place: { daemon, machine: 'Durian' } },
    createElement(panelOf(w), { subject: 'A1', item: 'A1', stamp: 's1', ...props } as PanelProps),
  );

const show = async (w: World, props: Record<string, unknown>, daemon?: string): Promise<HTMLElement> => {
  view = await mount(element(w, props, daemon));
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

/** A browser that tells what is in sight: `end` says whether the end of the text is, for as long as it has to be. */
const withSight = () => {
  const putBack = rememberOwn(globalThis, 'IntersectionObserver');
  const watching = new Set<(seen: boolean) => void>();
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    private readonly tell: (seen: boolean) => void;
    constructor(hear: (entries: readonly { readonly isIntersecting: boolean }[]) => void) {
      this.tell = seen => hear([{ isIntersecting: seen }]);
    }
    observe(): void {
      watching.add(this.tell);
    }
    disconnect(): void {
      watching.delete(this.tell);
    }
  };
  jest.useFakeTimers();
  return {
    end: async (inSight: boolean, ms: number = END_SEEN_MS) =>
      await interact(async () => {
        for (const tell of [...watching]) tell(inSight);
        jest.advanceTimersByTime(ms);
        await flush();
      }),
    /** Time goes by, and nothing comes into sight or leaves it. */
    pass: async (ms: number) =>
      await interact(async () => {
        jest.advanceTimersByTime(ms);
        await flush();
      }),
    restore: () => {
      jest.useRealTimers();
      putBack();
    },
  };
};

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

  it('the yes waits for the end of the text and says so, for each version anew', async () => {
    const { end, restore } = withSight();
    try {
      const w = world([withSpec(2, V2)]);
      const root = await show(w, { task: 'F1', kind: 'spec' });
      const says = () => [approve(root)?.textContent?.trim(), approve(root)?.disabled];
      expect(says()).toEqual(['Read to the end first', true]);
      await interact(() => approve(root)?.click());
      await end(false);
      expect(says()).toEqual(['Read to the end first', true]);
      await end(true);
      expect(says()).toEqual(['Approve version 2', false]);
      expect(w.approvals).toEqual([]);

      w.tasks.set('F1', withSpec(3, V3));
      w.state.current = specState({ version: 3 });
      await changed(w, 'F1');
      await interact(() => root.querySelector<HTMLButtonElement>('[data-newer] button')?.click());
      await interact(async () => {
        await flush();
        jest.advanceTimersByTime(APPROVE_SETTLE_MS);
      });
      expect(says()).toEqual(['Read to the end first', true]);
      await end(true);
      expect(says()).toEqual(['Approve version 3', false]);
    } finally {
      restore();
    }
  });

  it('a text that was only opened is not called read; one that was read to its end is, and its yes stands open at once', async () => {
    const { end, restore } = withSight();
    try {
      const open = async (markdown = V2, daemon?: string) => {
        await view?.unmount();
        const root = await show(world([withSpec(2, markdown)]), { task: 'F1', kind: 'spec' }, daemon);
        return {
          again: root.querySelector('[data-again]')?.textContent,
          says: [approve(root)?.textContent?.trim(), approve(root)?.disabled],
        };
      };
      const unread = { again: undefined, says: ['Read to the end first', true] };
      expect(await open()).toEqual(unread);
      expect(await open()).toEqual(unread);
      await end(true);
      expect(await open()).toEqual({ again: 'You read this version here before.', says: ['Approve version 2', false] });
      // Another text under the same number, and the same task on another machine: nobody read those.
      expect((await open(V3)).says).toEqual(unread.says);
      expect(await open(V2, 'daemon/desktop')).toEqual(unread);
    } finally {
      restore();
    }
  });

  it('an item that saw the end itself says so to the board, and hears of a text that was read before', async () => {
    const told: { readonly version: number; readonly read?: boolean; readonly onEnd?: () => void }[] = [];
    const item = { task: 'F1', kind: 'spec', approve: 'host', onSpec: (seen: never) => void told.push(seen) };
    await show(world([withSpec(2, V2)]), item);
    expect(told.at(-1)).toMatchObject({ version: 2, read: false });
    await interact(() => told.at(-1)?.onEnd?.());
    expect(told.at(-1)).toMatchObject({ version: 2, read: true });
    await view?.unmount();
    told.length = 0;
    const root = await show(world([withSpec(2, V2)]), item);
    expect(told.at(-1)).toMatchObject({ version: 2, read: true });
    expect(root.querySelector('[data-again]')).not.toBeNull();
    // The next version was read by nobody.
    await view?.unmount();
    await show(world([withSpec(3, V3)]), item);
    expect(told.at(-1)).toMatchObject({ version: 3, read: false });
  });

  it('takes no press while the text does not stand on the page whole, and takes it once it does', async () => {
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(approve(root)?.disabled).toBe(false);
    // The text is being read again: what stands there is a stand-in.
    const reading = document.createElement('span');
    reading.setAttribute(PENDING_PROSE_ATTRIBUTE, '');
    await interact(() => root.querySelector('[data-shown-whole]')?.append(reading));
    await settleUntil(
      () => approve(root)?.disabled === true,
      () => 'the button still takes a press',
      interact,
    );
    await interact(() => approve(root)?.click());
    expect(w.approvals).toEqual([]);
    await interact(() => reading.remove());
    await settleUntil(
      () => approve(root)?.disabled === false,
      () => 'the button never took a press again',
      interact,
    );
    await interact(() => approve(root)?.click());
    await settleUntil(
      () => w.approvals.length === 1,
      () => 'no press',
      interact,
    );
  });

  it('says beside Approve, for a make task only, the real stops of rounds and nothing about money (as the task page and the agenda ask do)', async () => {
    const make = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(make.querySelector('.fy-work-approve__note')?.textContent).toBe(ROUNDS_STOPS);
    expect(make.querySelector('.fy-work-approve__note')?.textContent).not.toMatch(/money/u);
    await view?.unmount();
    const findOut = specTask(
      { id: 'F1', lastTouchedAt: '2026-08-01T09:02:00.000Z' },
      { kind: 'find-out', spec: { version: 2, bytes: specBytes(V2), markdown: V2 } },
    );
    const other = await show(world([findOut]), { task: 'F1', kind: 'spec' });
    expect(approve(other)).not.toBeNull();
    expect(other.querySelector('.fy-work-approve__note')).toBeNull();
    await view?.unmount();
    // Decided no loop: no rounds build it, so no stop of rounds is named.
    const w = world([withSpec(2, V2)]);
    w.state.current = specState({ reasons: [{ code: 'no-loop', text: 'Loop: no. A mistake here is easy to see.' }] });
    const alone = await show(w, { task: 'F1', kind: 'spec' });
    expect(approve(alone)).not.toBeNull();
    expect(alone.querySelector('.fy-work-approve__note')).toBeNull();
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

  describe('a drawing in the text', () => {
    const FENCE = '```';
    const DRAWN = `# Kettle\n\n${FENCE}mermaid\nflowchart TD\n  a --> b\n  %% and no lid\n${FENCE}\n\n## Lid\n\n${FENCE}tierlist title="Lids"\nS: Round\n${FENCE}\n\nA round lid.\n\n## Plans\n\n${FENCE}fy-render\ntype: chart\nalt: Water\n---\n{kind: bar}\n${FENCE}\n`;
    const sources = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>('[data-source]')].map(each => each.dataset.source);
    const holds = (root: HTMLElement, wanted: string) =>
      settleUntil(
        () => sources(root).join(' ') === wanted,
        () => sources(root).join(' '),
        interact,
      );

    it('stands above its source, which is open while the version waits: the yes waits for every one of them', async () => {
      const root = await show(world([withSpec(2, DRAWN)]), { task: 'F1', kind: 'spec' });
      await holds(root, 'open open open');
      expect(root.querySelectorAll('[data-page-drawing] > :first-child[data-work-illustrations]')).toHaveLength(3);
      for (const each of ['mermaid', '%% and no lid', 'tierlist title="Lids"', 'S: Round', 'alt: Water'])
        expect([...root.querySelectorAll('[data-source]')].map(source => source.textContent).join('')).toContain(each);
      await settleUntil(
        () => approve(root)?.disabled === false,
        () => 'the yes is held',
        interact,
      );
      // One source that is being read again takes the yes back.
      const last = [...root.querySelectorAll('[data-source] [data-shown-whole]')].at(-1)?.firstElementChild;
      await interact(() => last?.setAttribute('data-fy-hm-pending', ''));
      await interact(() => flush());
      expect(approve(root)?.disabled).toBe(true);
      await interact(() => last?.removeAttribute('data-fy-hm-pending'));
      await interact(() => flush());
      expect(approve(root)?.disabled).toBe(false);
    });

    it('that is still being made holds the end of the text back', async () => {
      const { end, pass, restore } = withSight();
      try {
        const root = await show(world([withSpec(2, DRAWN)]), { task: 'F1', kind: 'spec' });
        await holds(root, 'open open open');
        const says = () => approve(root)?.textContent?.trim();
        const drawing = root.querySelector('[data-page-drawing]');
        drawing?.setAttribute(COMING_DRAWING_ATTRIBUTE, '');
        await end(true);
        await end(true);
        expect(says()).toBe('Read to the end first');
        drawing?.removeAttribute(COMING_DRAWING_ATTRIBUTE);
        // It pushed the end out of sight.
        await end(false);
        expect(says()).toBe('Read to the end first');
        // Another one is there just before the time is over: the end stays for a whole new moment.
        drawing?.setAttribute(COMING_DRAWING_ATTRIBUTE, '');
        await end(true, END_SEEN_MS - 50);
        drawing?.removeAttribute(COMING_DRAWING_ATTRIBUTE);
        await pass(50);
        expect(says()).toBe('Read to the end first');
        // And so it does when the end was moved, whatever moved it.
        await pass(END_SEEN_MS / 2);
        const mark = root.querySelector('.fy-work-doc__end');
        if (mark === null) throw new Error('no end');
        mark.getBoundingClientRect = () => ({ top: 40, bottom: 41 }) as DOMRect;
        await pass(END_SEEN_MS / 2);
        expect(says()).toBe('Read to the end first');
        await pass(END_SEEN_MS);
        expect(says()).toBe('Approve version 2');
      } finally {
        restore();
      }
    });

    it('has its source a press away once nobody is asked, and a newer version opens nothing under the reader', async () => {
      const w = world([withSpec(2, DRAWN)]);
      w.state.current = specState({ state: 'approved', canApprove: false });
      const root = await show(w, { task: 'F1', kind: 'spec' });
      await holds(root, 'folded folded folded');
      w.tasks.set('F1', withSpec(3, V3));
      w.state.current = specState({ version: 3 });
      await changed(w, 'F1');
      expect(root.querySelector('[data-newer="3"]')).not.toBeNull();
      expect(sources(root).join(' ')).toBe('folded folded folded');
    });

    it('is drawn in the plans of the task too, where no source folds', async () => {
      const root = await show(world([withSpec(2, DRAWN)]), { task: 'F1', kind: 'plans' });
      await holds(root, 'open');
      expect(root.querySelector('[data-page-drawing]')).not.toBeNull();
    });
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

  it('says "first time" only the first time', async () => {
    const first = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(first.querySelector('[data-first]')).not.toBeNull();
    await view?.unmount();
    const again = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec' });
    expect(again.querySelector('[data-first]')).toBeNull();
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

  it('leaves the yes to a host that says it itself: the version and the text, no button and no word about a yes', async () => {
    const root = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec', approve: 'host' });
    expect(root.querySelector('.fy-work-state')?.textContent).toBe('version 2 of &F1');
    expect(root.textContent).toContain('A round lid.');
    expect(root.querySelector('.fy-work-approve, .fy-item-work__approve-wait')).toBeNull();
    expect(root.textContent).not.toMatch(/approve|yes/iu);
    const doc = root.querySelector('.fy-work-doc');
    expect([
      doc?.getAttribute('data-doc-task'),
      doc?.getAttribute('data-doc-page'),
      doc?.getAttribute('data-doc-version'),
    ]).toEqual(['F1', 'spec', '2']);
  });

  it('tells its host which version is on screen, the newest one, and whether a yes to the one on screen would be taken', async () => {
    const unread = { read: false, onEnd: expect.any(Function) };
    const seen: unknown[] = [];
    const w = world([withSpec(2, V2)]);
    const root = await show(w, { task: 'F1', kind: 'spec', approve: 'host', onSpec: (at: unknown) => seen.push(at) });
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 2, newest: 2, canApprove: true, whole: true, ...unread });
    w.tasks.set('F1', withSpec(3, V3));
    w.state.current = specState({ version: 3 });
    await changed(w, 'F1');
    // The text the reader has is still version 2, which the board has left: nothing can be approved until version 3 is read.
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 2, newest: 3, canApprove: false, whole: true, ...unread });
    jest.useFakeTimers();
    try {
      await interact(() => root.querySelector<HTMLButtonElement>('[data-newer] button')?.click());
      await interact(() => flush());
      // A moment after the text changed under the reader a press is still not taken, here as in the panel's own button.
      expect(seen.at(-1)).toEqual({ task: 'F1', version: 3, newest: 3, canApprove: false, whole: true, ...unread });
      await interact(async () => {
        jest.advanceTimersByTime(APPROVE_SETTLE_MS);
      });
      expect(seen.at(-1)).toEqual({ task: 'F1', version: 3, newest: 3, canApprove: true, whole: true, ...unread });
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells its host which item asks for the yes, as the daemon names it', async () => {
    const seen: unknown[] = [];
    const w = world([withSpec(2, V2)]);
    w.state.current = specState({ agenda: 'A7' });
    await show(w, { task: 'F1', kind: 'spec', approve: 'host', onSpec: (at: unknown) => seen.push(at) });
    expect(seen.at(-1)).toMatchObject({ canApprove: true, asks: 'A7' });
  });

  it('tells its host that there is no spec to show, for a task without one and for a task it cannot read', async () => {
    for (const tasks of [[boardTask('F1')], []]) {
      const seen: unknown[] = [];
      await show(world(tasks), { task: 'F1', kind: 'spec', approve: 'host', onSpec: (at: unknown) => seen.push(at) });
      expect(seen).toEqual([null]);
      await view?.unmount();
    }
  });

  it('says nothing to its host of a version whose text is not on the read: that one was not shown', async () => {
    const seen: unknown[] = [];
    const root = await show(world([withSpec(2, '')]), {
      task: 'F1',
      kind: 'spec',
      approve: 'host',
      onSpec: (at: unknown) => seen.push(at),
    });
    expect(root.textContent).toContain('The text of version 2 is not on this read.');
    expect(seen).toEqual([]);
  });

  it('says at the foot of the text that the host’s yes starts a ferret, and with what, and nothing where it starts nobody', async () => {
    const w = world([withSpec(2, V2)]);
    w.start.current = { state: 'yes', starts: 'Garden Claude' };
    const root = await show(w, { task: 'F1', kind: 'spec', approve: 'host', answers: true });
    const line = root.querySelector('[data-yes-starts]');
    expect(line?.textContent).toBe('Your yes starts a ferret, with Garden Claude.');
    await view?.unmount();
    // Its lead only stopped: the yes starts that one again.
    const wakes = world([withSpec(2, V2)]);
    wakes.start.current = { state: 'yes', wakes: 'Mara' };
    const again = await show(wakes, { task: 'F1', kind: 'spec', approve: 'host', answers: true });
    expect(again.querySelector('[data-yes-starts]')?.textContent).toBe('Your yes starts Mara again.');
    await view?.unmount();
    // Another live ferret has the task and gets the yes: nobody is started.
    const held = world([withSpec(2, V2)]);
    held.start.current = { state: 'held', ferret: 'f-nova' as never, name: 'Nova' };
    const theirs = await show(held, { task: 'F1', kind: 'spec', approve: 'host', answers: true });
    expect(theirs.querySelector('.fy-work-doc')).not.toBeNull();
    expect(theirs.querySelector('[data-yes-starts]')).toBeNull();
    await view?.unmount();
    // A lead hears the yes: it starts nobody, and the item says nothing of it.
    const led = await show(world([withSpec(2, V2)]), { task: 'F1', kind: 'spec', approve: 'host', answers: true });
    expect(led.querySelector('.fy-work-doc')).not.toBeNull();
    expect(led.querySelector('[data-yes-starts]')).toBeNull();
  });

  it('keeps no foot over the text for a host: its buttons stand under the view, and a document that is only read says nothing of a yes', async () => {
    const w = world([withSpec(2, V2)]);
    w.start.current = { state: 'yes', starts: 'Garden Claude' };
    const root = await show(w, { task: 'F1', kind: 'spec', approve: 'host', answers: true });
    expect(root.querySelector<HTMLElement>('.fy-work-doc')?.dataset.foot).toBeUndefined();
    expect(root.querySelector('[data-yes-starts]')).not.toBeNull();
    // A newer version came: the yes to this one starts nobody any more.
    w.tasks.set('F1', withSpec(3, V3));
    w.state.current = specState({ version: 3 });
    await changed(w, 'F1');
    expect(root.querySelector('[data-newer]')).not.toBeNull();
    expect(root.querySelector('[data-yes-starts]')).toBeNull();
    await view?.unmount();
    const reads = world([withSpec(2, V2)]);
    reads.start.current = { state: 'yes', starts: 'Garden Claude' };
    const other = await show(reads, { task: 'F1', kind: 'spec', approve: 'host' });
    expect(other.querySelector('.fy-work-doc')).not.toBeNull();
    expect(other.querySelector('[data-yes-starts]')).toBeNull();
  });

  it('says a task with no spec has none, in one sentence', async () => {
    const w = world([boardTask('F1')]);
    const root = await show(w, { task: 'F1', kind: 'spec' });
    expect(root.querySelector('[data-item-work-note="F1"]')?.textContent).toBe('&F1 has no spec yet.');
  });
});

describe('the other documents of a task', () => {
  const PLANS = '# Kettle\n\n## Plans\n\n- the lid\n- the handle\n';
  const work = {
    stage: 'done',
    spec: { version: 1, bytes: specBytes(PLANS), markdown: PLANS },
    discovery: {
      outcome: { outcome: 'clear' },
      assumptions: [{ text: 'water is there', blocking: true, status: 'settled' }],
    },
  };
  const kettle = specTask(
    { id: 'F1', progress: { now: '', doneSoFar: 'It boils.', next: '' }, howToTest: '1. Press the button\n2. Wait' },
    work,
  );
  const lid = boardTask('F2', { title: 'Lid', parent: { id: 'F1' }, laneId: 'built', lane: 'built' });

  it('draws the plans with the tasks made from them, what discovery settled, and the result with how to test it', async () => {
    const w = world([kettle, lid]);
    const plans = await show(w, { task: 'F1', kind: 'plans' });
    await settleUntil(
      () => plans.textContent?.includes('&F2 Lid') === true,
      () => plans.textContent ?? '',
      interact,
    );
    expect(plans.textContent).toContain('the handle');
    expect(plans.querySelector('.fy-work-doc')?.getAttribute('data-doc-page')).toBe('plans');
    await view?.unmount();
    expect((await show(w, { task: 'F1', kind: 'discovery' })).textContent).toContain('water is there');
    await view?.unmount();
    const result = await show(w, { task: 'F1', kind: 'result' });
    expect(result.textContent).toContain('It boils.');
    expect(result.querySelector('[data-test-steps="2"]')).not.toBeNull();
  });

  it('tells an item which documents the task has, in the order they were written, and draws nothing', async () => {
    const told = async (tasks: TaskView[]) => {
      const heard: unknown[] = [];
      const w = world(tasks);
      const root = await show(w, { task: 'F1', kind: 'documents', onDocuments: (has: unknown) => heard.push(has) });
      expect(root.textContent).toBe('');
      return { w, heard };
    };
    const { w, heard } = await told([kettle, lid]);
    expect(heard).toEqual([
      [
        { kind: 'discovery', name: 'Discovery' },
        { kind: 'spec', name: 'Spec' },
        { kind: 'plans', name: 'Plans' },
      ],
    ]);
    // The task moved: only a document that comes or goes is told.
    w.tasks.set('F1', { ...kettle, title: 'Kettle, red', lastTouchedAt: '2026-08-01T10:00:00.000Z' });
    await changed(w, 'F1');
    expect(heard).toHaveLength(1);
    await view?.unmount();
    expect((await told([boardTask('F1')])).heard).toEqual([[]]);
    await view?.unmount();
    // A task that is gone, or one this device may not see.
    expect((await told([])).heard).toEqual([null]);
  });

  it('tells of the Discovery a task came from, whose answer and design are read there and never copied', async () => {
    const pot = specTask(
      { id: 'F2' },
      {
        stage: 'spec',
        spec: { version: 1, bytes: 5, markdown: 'A pot' },
        origin: { kind: 'discovery', of: 'F1', change: 'The pot gets a lid.' },
      },
    );
    const heard: unknown[] = [];
    const onDocuments = (has: unknown) => heard.push(has);
    await show(world([kettle, pot]), { task: 'F2', kind: 'documents', onDocuments });
    const found = { kind: 'from-discovery', name: 'From discovery' };
    const spec = { kind: 'spec', name: 'Spec' };
    expect(heard).toEqual([[found, spec]]);
    await view?.unmount();
    // A design that was made there stands here too.
    heard.length = 0;
    await show(world([kettle, pot], new Set(), 'F1'), { task: 'F2', kind: 'documents', onDocuments });
    expect(heard).toEqual([[found, { kind: 'design', name: 'Design', task: 'F1' }, spec]]);
    await view?.unmount();
    // The Discovery is gone: its tab stays and says so.
    heard.length = 0;
    await show(world([pot]), { task: 'F2', kind: 'documents', onDocuments });
    expect(heard).toEqual([[found, spec]]);
    await view?.unmount();
    const gone = await show(world([pot]), { task: 'F2', kind: 'from-discovery' });
    expect(gone.textContent).toContain('It is not on this machine');
    await view?.unmount();
    const there = await show(world([kettle, pot]), { task: 'F2', kind: 'from-discovery' });
    // What the task changes is what decides whether it needs a yes: it stands over the answer.
    expect(there.textContent).toStartWith('What it changes: The pot gets a lid.');
    expect(there.textContent).toContain('water is there');
  });

  it('is one sentence where the task has no such document', async () => {
    const w = world([boardTask('F1')]);
    for (const [kind, words] of [
      ['plans', '&F1 is done in one piece: it has no plans.'],
      ['discovery', '&F1 has no discovery yet.'],
      ['design', '&F1 has no design yet.'],
      ['result', '&F1 has no result yet.'],
    ] as const) {
      expect((await show(w, { task: 'F1', kind })).querySelector('[data-item-work-note="F1"]')?.textContent).toBe(
        words,
      );
      await view?.unmount();
    }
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
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'result', stamp: 's', approve: 'host' })).toBe(true);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'documents', stamp: 's', onDocuments: () => {} })).toBe(
      true,
    );
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'documents', stamp: 's', onDocuments: 'x' })).toBe(false);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'notes', stamp: 's' })).toBe(false);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'spec', stamp: 's', approve: 'me' })).toBe(false);
    expect(isItemWorkProps({ item: 'A1', task: 'F1', kind: 'spec', stamp: 's', onSpec: 'x' })).toBe(false);
    expect(isItemWorkProps(null)).toBe(false);
  });
});

describe('the manifest', () => {
  it('offers a panel in the slot the Agenda names', () => {
    expect(manifest.ui.panels.some(panel => panel.slot === 'agenda.item-work' && panel.id === 'item-work')).toBe(true);
  });
});
