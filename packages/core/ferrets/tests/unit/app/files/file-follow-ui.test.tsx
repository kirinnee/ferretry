import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { DaemonCallError } from '@ferretry/app';
import { WithViewPlace } from '@ferretry/app/testing';
import { type ReactElement, useRef } from 'react';
import { draftsFor } from '../../../../app/features/files/file-drafts.ts';
import { useFileInstanceSurface } from '../../../../app/features/files/file-instance-surface.tsx';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { type OpenFileTab, resetFilesTabStates } from '../../../../app/features/files/files-tab-model.ts';
import type { FollowTimers } from '../../../../app/features/files/use-follow.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type FsCall, type FsFixture, fsClient, scopeOf } from './support/fs-client.ts';

/** An open file that follows what a ferret writes: the reading view, the editor with typed text, and when it does not ask. */

const [V1, V2, V3] = ['a', 'b', 'c'].map(digit => digit.repeat(64)) as [string, string, string];
const BASE = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\n';
const THEIRS = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nL8\n';
const NOW = new Date(2026, 11, 22, 13, 5).getTime();

const fixture: FsFixture = {};
let calls: FsCall[] = [];
const waiting: { id: number; run: () => void; ms: number }[] = [];
let nextTimer = 0;
const timers: FollowTimers = {
  set: (run, ms) => {
    nextTimer += 1;
    waiting.push({ id: nextTimer, run, ms });
    return nextTimer;
  },
  clear: handle => {
    const at = waiting.findIndex(entry => entry.id === handle);
    if (at >= 0) waiting.splice(at, 1);
  },
};
const scopes: ReturnType<typeof scopeOf>[] = [];
/** While set, the answer to a "has it changed?" question is held back on its way (the read has already run). */
let held: Promise<void> | null = null;
const fresh = () => {
  calls = [];
  const inner = fsClient(() => fixture, calls);
  const client = {
    ...inner,
    call: async (route: string, init?: Parameters<typeof inner.call>[1]) => {
      const answer = await inner.call(route, init);
      if (route.endsWith('/fs/file') && init?.query?.known !== undefined && held !== null) await held;
      return answer;
    },
  } as typeof inner;
  const made = scopeOf(client, 'work');
  scopes.push(made);
  return made;
};
const setDisk = (content: string, version: string): void => {
  fixture.files = { 'a.ts': { path: 'a.ts', content, version } };
};

/** The window's own width: a plain value left there would hide `setViewport` from every later file in this process. */
let putWidthBack = (): void => undefined;
beforeEach(() => {
  putWidthBack = rememberOwn(window, 'innerWidth');
  held = null;
  waiting.length = 0;
  setDisk(BASE, V1);
  fixture.save = () => new Error('a follow never saves');
  resetFilesTabStates();
  resetFsProbes();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1_280 });
});
afterEach(() => {
  putWidthBack();
  resetFsProbes();
  for (const made of scopes.splice(0)) {
    const drafts = draftsFor(made);
    for (const path of drafts.unsavedPaths()) drafts.drop(path);
  }
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

const settle = async (ready?: () => boolean): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 300; turn += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
      if (turn >= 2 && (ready === undefined || ready())) return;
    }
  });
};
/** Lets the asking go once: fires the one wait and lets its question and the answer settle. */
const askOnce = async (): Promise<number> => {
  const entry = must(waiting.shift(), 'a wait to fire');
  await interact(async () => {
    entry.run();
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  });
  return entry.ms;
};
const followReads = (): FsCall[] =>
  calls.filter(call => call.route.endsWith('/fs/file') && call.query.known !== undefined);

const Surface = ({ scope, line }: { scope: ReturnType<typeof scopeOf>; line?: number }) => {
  // The tab is a value of the page's own state: the same object every render, as it is there.
  const tab = useRef<OpenFileTab>({
    path: 'a.ts',
    view: 'normal',
    ...(line === undefined ? {} : { selection: { line } }),
  }).current;
  const parts = useFileInstanceSurface({
    scope,
    tab,
    repo: false,
    probeRefreshing: false,
    onReloadProbe: () => undefined,
    onBack: () => undefined,
    onViewChange: () => undefined,
    onClearSelection: () => undefined,
    focusRequest: 0,
    focusedRequest: useRef(0),
    drafts: draftsFor(scope),
    discardAsk: { ask: async () => true, element: null },
    follow: { now: () => NOW, timers },
  });
  return (
    <div className="kt-fs">
      {parts?.bar}
      {parts?.notice}
      <div ref={parts?.paneRef} data-pane="">
        {parts?.body}
      </div>
    </div>
  );
};
const open = async (element: ReactElement) => {
  const mounted = await mount(element);
  await settle();
  return mounted;
};
const press = async (container: HTMLElement, selector: string, waitFor?: string): Promise<void> => {
  await interact(() => must(container.querySelector<HTMLElement>(selector), selector).click());
  await settle(waitFor === undefined ? undefined : () => container.querySelector(waitFor) !== null);
};
const viewOf = (container: HTMLElement): EditorView =>
  must(EditorView.findFromDOM(must(container.querySelector<HTMLElement>('.cm-editor'), 'the editor')), 'its view');
const text = (container: HTMLElement): string => container.textContent ?? '';

describe('the reading view follows the file', () => {
  it('asks quietly with the version it shows; the same version changes nothing and says nothing', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      expect(waiting).toHaveLength(1);
      await askOnce();
      expect(followReads().map(call => [call.query.known, call.quiet])).toEqual([[V1, true]]);
      expect(text(mounted.container)).toContain('l8');
      expect(mounted.container.querySelector('[data-follow-updated]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('a change on disk replaces the text quietly and says when, in one line', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      setDisk(THEIRS, V2);
      await askOnce();
      expect(text(mounted.container)).toContain('L8');
      const line = must(
        mounted.container.querySelector('[data-follow-updated]'),
        'the line about the update',
      ).textContent;
      expect(line).toBe(
        `Updated by a change on disk, ${new Date(NOW).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
      );
      // The next question is about the new version.
      await askOnce();
      expect(followReads().map(call => call.query.known)).toEqual([V1, V2]);
    } finally {
      await mounted.unmount();
    }
  });

  it('one "not found" while a ferret rewrites the file is not a deletion: the next question brings the new text', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      fixture.files = { 'a.ts': new DaemonCallError(404, 'not_found', 'not found: a.ts') };
      await askOnce();
      // Nothing was dropped, and the one more question waits 2 s whatever the pace (the ferret is not working in this test: 10 s).
      expect(text(mounted.container)).toContain('l8');
      expect(text(mounted.container)).not.toContain('not found');
      expect(waiting.map(entry => entry.ms)).toEqual([2000]);
      setDisk(THEIRS, V2);
      await askOnce();
      expect(text(mounted.container)).toContain('L8');
      expect(text(mounted.container)).not.toContain('not found');
      expect(must(mounted.container.querySelector('[data-follow-updated]'), 'the line about the update')).toBeTruthy();
      // The asking goes on at its own pace, about the new version.
      await askOnce();
      expect(followReads().map(call => call.query.known)).toEqual([V1, V1, V2]);
    } finally {
      await mounted.unmount();
    }
  });

  it('a file gone now says today’s words and the old text is removed; one masked now shows no old text', async () => {
    const gone = await open(<Surface scope={fresh()} />);
    try {
      fixture.files = { 'a.ts': new DaemonCallError(404, 'not_found', 'not found: a.ts') };
      // One "not found" is not a deletion yet: it is asked once more at the next working turn; the second one in a row says it.
      await askOnce();
      expect(text(gone.container)).toContain('l8');
      expect(waiting.map(entry => entry.ms)).toEqual([2000]);
      await askOnce();
      expect(text(gone.container)).not.toContain('l8');
      expect(text(gone.container)).toContain('not found');
    } finally {
      await gone.unmount();
    }
    setDisk(BASE, V1);
    const masked = await open(<Surface scope={fresh()} />);
    try {
      fixture.files = { 'a.ts': { path: 'a.ts', content: 'key=*****\n', readOnly: 'masked', redacted: true } };
      await askOnce();
      expect(text(masked.container)).not.toContain('l8');
      expect(text(masked.container)).toContain('key=');
      // Nothing to compare a version with any more: it stops asking.
      expect(waiting).toEqual([]);
    } finally {
      await masked.unmount();
    }
  });

  it('a question answered AFTER the person pressed Reload does not put the older text over the newer one', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      setDisk(THEIRS, V2);
      let release: () => void = () => undefined;
      held = new Promise<void>(resolve => {
        release = resolve;
      });
      const entry = must(waiting.shift(), 'a wait to fire');
      await interact(async () => {
        entry.run();
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      // The file moves on again, and the person presses Reload: the read it starts is the newer one.
      setDisk(THEIRS.replace('L8', 'NEWEST'), V3);
      held = null;
      await press(mounted.container, '[aria-label^="Reload"]');
      expect(text(mounted.container)).toContain('NEWEST');
      release();
      await settle();
      expect(text(mounted.container)).toContain('NEWEST');
      expect(text(mounted.container)).not.toContain('L8');
    } finally {
      await mounted.unmount();
    }
  });

  it('a file opened at a line is scrolled to it once: a change on disk does not pull a reader who scrolled away back', async () => {
    const mounted = await open(<Surface scope={fresh()} line={3} />);
    const original = HTMLElement.prototype.getBoundingClientRect;
    const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
    try {
      const pane = must(mounted.container.querySelector<HTMLElement>('[data-pane]'), 'the pane');
      pane.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        return this.classList.contains('kt-fs-band')
          ? ({ top: 4_000 - pane.scrollTop } as DOMRect)
          : original.call(this);
      };
      pane.scrollTop = 777;
      setDisk(THEIRS, V2);
      await askOnce();
      expect(text(mounted.container)).toContain('L8');
      expect(pane.scrollTop).toBe(777);
    } finally {
      putRectBack();
      await mounted.unmount();
    }
  });

  it('text the reader has selected is not replaced under them, and is not even asked about (the answer would be thrown away, whole file each time)', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      const root = must(mounted.container.querySelector('.kt-fs-pre'), 'the code');
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node: Node | null = null;
      while (walker.nextNode()) {
        if ((walker.currentNode.textContent ?? '').trim().length > 1) {
          node = walker.currentNode;
          break;
        }
      }
      const chosen = must(document.getSelection(), 'a selection');
      chosen.setBaseAndExtent(must(node, 'a text node'), 0, must(node, 'a text node'), 2);
      setDisk(THEIRS, V2);
      for (let turn = 0; turn < 3; turn += 1) await askOnce();
      expect(followReads()).toEqual([]);
      expect(text(mounted.container)).not.toContain('L8');
      expect(node?.isConnected).toBe(true);
      // The selection ends; the next question takes the change.
      chosen.removeAllRanges();
      await askOnce();
      expect(followReads()).toHaveLength(1);
      expect(text(mounted.container)).toContain('L8');
    } finally {
      document.getSelection()?.removeAllRanges();
      await mounted.unmount();
    }
  });

  it('a question that fails is not shown and the wait grows', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      fixture.files = { 'a.ts': new TypeError('Failed to fetch') };
      expect(await askOnce()).toBe(10_000);
      expect(text(mounted.container)).toContain('l8');
      expect(waiting.map(entry => entry.ms)).toEqual([20_000]);
    } finally {
      await mounted.unmount();
    }
  });

  it('asks nothing while the page is hidden, and asks at once when it is back', async () => {
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      expect(waiting).toEqual([]);
      const before = followReads().length;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      await settle(() => followReads().length > before);
      expect(followReads().length).toBe(before + 1);
    } finally {
      await mounted.unmount();
    }
  });

  it('asks nothing while the machine is locked or offline', async () => {
    const place = (online: boolean, locked: boolean) =>
      ({
        daemon: 'a',
        machine: 'A',
        online,
        authority: () => (locked ? { kind: 'locked' } : { kind: 'open' }),
      }) as never;
    for (const [online, locked] of [
      [false, false],
      [true, true],
    ] as const) {
      const mounted = await open(
        <WithViewPlace place={place(online, locked)}>
          <Surface scope={fresh()} />
        </WithViewPlace>,
      );
      try {
        expect(waiting).toEqual([]);
        expect(followReads()).toEqual([]);
      } finally {
        await mounted.unmount();
      }
    }
  });

  it('a file with no version to ask with (not text) is not asked about', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', binary: true } };
    const mounted = await open(<Surface scope={fresh()} />);
    try {
      expect(waiting).toEqual([]);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a file being edited follows the file', () => {
  // The editor is a lazy chunk (`lazy(() => import('./file-editor.tsx'))`). Run alone, the first case below waits for `.cm-content`
  // in short polls while it loads, and those polls add up to 3.4 s of real waiting: over the unit-real-guard's 2 s, which fails the
  // case after it has run. In a suite another file has already loaded the chunk. The merge code (`DraftRegistry.#take` awaits it) is a
  // lazy chunk too and is loaded here with it; only the editor half is measured. Loading them is what a page does once its chunks are
  // in: no wait is raised and the cases still wait for the same turns.
  beforeAll(async () => {
    await Promise.all([
      import('../../../../app/features/files/file-editor.tsx'),
      import('../../../../app/features/files/file-follow-merge.ts'),
    ]);
  });

  const startEditing = async (scope: ReturnType<typeof scopeOf>) => {
    const mounted = await open(<Surface scope={scope} />);
    await press(mounted.container, '[data-fs-edit]', '.cm-content');
    // happy-dom fires `selectionchange` INSIDE the call that sets a selection (a browser fires it later). A focused CodeMirror would
    // handle it while it is still updating, throw, and the error would land on whichever test runs next. An editor without focus ignores it.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return mounted;
  };
  const type = async (container: HTMLElement, changes: { from: number; to?: number; insert: string }) => {
    await interact(() => viewOf(container).dispatch({ changes }));
    await settle();
  };

  it('nothing typed: the editor takes the new text, with no marks, and says it was updated', async () => {
    const mounted = await startEditing(fresh());
    try {
      setDisk(THEIRS, V2);
      await askOnce();
      expect(viewOf(mounted.container).state.doc.toString()).toBe(THEIRS);
      expect(mounted.container.querySelector('.kt-fs-followed')).toBeNull();
      expect(text(mounted.container)).toContain('Updated by a change on disk');
    } finally {
      await mounted.unmount();
    }
  });

  it('typed text on other lines: theirs is merged in; cursor and selection stay; the lines are marked; undo takes back only the typing; nothing is saved', async () => {
    const mounted = await startEditing(fresh());
    try {
      await type(mounted.container, { from: 0, insert: 'MINE ' });
      const view = viewOf(mounted.container);
      await interact(() => view.dispatch({ selection: { anchor: 3 } }));
      setDisk(THEIRS, V2);
      await askOnce();
      expect(view.state.doc.toString()).toBe(`MINE ${THEIRS}`);
      expect(view.state.selection.main.head).toBe(3);
      expect(mounted.container.querySelectorAll('.kt-fs-followed')).toHaveLength(1);
      expect(text(mounted.container)).toContain('A change on disk was merged into your text.');
      expect(calls.filter(call => call.route.startsWith('PUT'))).toEqual([]);
      // The person's undo takes back their typing and leaves the ferret's change.
      await interact(() => {
        undo(view);
      });
      expect(view.state.doc.toString()).toBe(THEIRS);
      // The draft now stands on theirs: the next question is about the new version, and a save would be against it.
      expect(draftsFor(scopes[0] as never).get('a.ts')).toMatchObject({ version: V2, base: THEIRS });
    } finally {
      await mounted.unmount();
    }
  });

  it('the same lines: the editor is not touched; "same lines" with the choice, which opens the conflict choices', async () => {
    const mounted = await startEditing(fresh());
    try {
      await type(mounted.container, { from: BASE.length - 3, to: BASE.length - 1, insert: 'mine' });
      const mine = viewOf(mounted.container).state.doc.toString();
      setDisk(THEIRS, V2);
      await askOnce();
      expect(viewOf(mounted.container).state.doc.toString()).toBe(mine);
      expect(text(mounted.container)).toContain('This file changed on the same lines');
      expect(mounted.container.querySelector('[data-conflict]')).toBeNull();
      await press(mounted.container, '[data-follow-choose]', '[data-conflict]');
      expect(mounted.container.querySelector('[data-conflict-mine]')).not.toBeNull();
      expect(calls.filter(call => call.route.startsWith('PUT'))).toEqual([]);
    } finally {
      await mounted.unmount();
    }
  });

  it('after a merge and then a clash only the clash is said: "merged" and "nothing was merged" are never on screen together', async () => {
    const lines = `${Array.from({ length: 9 }, (_, at) => `v${String(at + 1)}`).join('\n')}\n`;
    setDisk(lines, V1);
    const mounted = await startEditing(fresh());
    try {
      await type(mounted.container, { from: 0, insert: 'x' });
      setDisk(lines.replace('v9', 'F9'), V2);
      await askOnce();
      expect(text(mounted.container)).toContain('A change on disk was merged into your text.');
      setDisk(lines.replace('v9', 'F9').replace('xv1', 'ferret'), V3);
      fixture.files = {
        'a.ts': { path: 'a.ts', content: lines.replace('v9', 'F9').replace('v1', 'ferret'), version: V3 },
      };
      await askOnce();
      expect(text(mounted.container)).toContain('This file changed on the same lines');
      expect(text(mounted.container)).not.toContain('A change on disk was merged into your text');
    } finally {
      await mounted.unmount();
    }
  });

  it('while a save is on its way nothing is asked', async () => {
    let release: () => void = () => undefined;
    fixture.save = () =>
      new Promise<{ version: string }>(resolve => {
        release = () => resolve({ version: V3 });
      });
    const mounted = await startEditing(fresh());
    try {
      await type(mounted.container, { from: 0, insert: 'MINE ' });
      await press(mounted.container, '[data-fs-save]');
      const before = followReads().length;
      await askOnce();
      expect(followReads().length).toBe(before);
      release();
      await settle();
    } finally {
      release();
      await mounted.unmount();
    }
  });
});
