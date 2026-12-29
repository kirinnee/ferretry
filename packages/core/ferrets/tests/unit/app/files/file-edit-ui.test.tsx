import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { DaemonCallError } from '@ferretry/app';
import { settleUntil, WithViewPlace } from '@ferretry/app/testing';
import { PlainEditor, useDiscardAsk } from '../../../../app/features/files/file-edit-panel.tsx';
import { DraftRegistry, draftsFor } from '../../../../app/features/files/file-drafts.ts';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { resetFilesTabStates } from '../../../../app/features/files/files-tab-model.ts';
import { FilesTab } from '../../../../app/features/files/files-tab.tsx';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type FsFixture, fsClient, scopeOf } from './support/fs-client.ts';

/** The editor screen as a person meets it: Edit, type, Save, a conflict, and the question before text is thrown away. */

const V1 = 'a'.repeat(64);
const V2 = 'b'.repeat(64);
let fixture: FsFixture = {};
let sent: { path: string; content: string; version: string }[] = [];
const scopes: ReturnType<typeof scopeOf>[] = [];
const scope = () => {
  const made = scopeOf(
    fsClient(() => fixture),
    'work',
  );
  scopes.push(made);
  return made;
};

/** The window's own width: a plain value left there would hide `setViewport` from every later file in this process. */
let putWidthBack = (): void => undefined;
beforeEach(() => {
  putWidthBack = rememberOwn(window, 'innerWidth');
  sent = [];
  fixture = {
    listings: { '': { entries: [{ name: 'a.ts', type: 'file', size: 4 }] } },
    files: { 'a.ts': { path: 'a.ts', content: 'one\n', version: V1 } },
    save: input => {
      sent.push(input);
      // The daemon now holds what was sent: a later read answers it.
      fixture.files = { ...fixture.files, [input.path]: { path: input.path, content: input.content, version: V2 } };
      return { version: V2 };
    },
  };
  resetFilesTabStates();
  resetFsProbes();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1_280 });
});
afterEach(() => {
  putWidthBack();
  resetFsProbes();
  // A draft holds a page-wide 'leave?' warning while it has unsaved text: none may outlive its test.
  for (const made of scopes.splice(0)) {
    const drafts = draftsFor(made);
    for (const path of drafts.unsavedPaths()) drafts.drop(path);
  }
});

/** The editor and the conflict view are chunks of their own: the page says so, in this line, until the first draw of one has its chunk. */
const onItsWay = (): string | undefined =>
  document.body.querySelector('[data-loading="page"]')?.textContent ?? undefined;
/** Three real turns of the loop, then until no chunk is on its way any more and `ready` says what the test is waiting for. */
const settle = async (ready?: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  await settleUntil(
    () => onItsWay() === undefined && (ready === undefined || ready()),
    () => onItsWay() ?? 'what the press brings up',
    interact,
  );
};
const byLabel = (container: HTMLElement, label: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[aria-label="${label}"]`), `an element labelled ${label}`);
/** What a press brings up, which the test then waits for (instead of a fixed time). */
const BRINGS: Readonly<Record<string, string>> = {
  '[data-fs-edit]': '.cm-content',
  '[data-conflict-merge]': '[data-conflict-save-merged]',
};
const press = async (container: HTMLElement, selector: string): Promise<void> => {
  await interact(() => must(container.querySelector<HTMLElement>(selector), selector).click());
  const brings = BRINGS[selector];
  await settle(brings === undefined ? undefined : () => container.querySelector(brings) !== null);
};
const openA = async (view: ReturnType<typeof scope>): Promise<Mounted> => {
  const mounted = await mount(<FilesTab scope={view} />);
  await settle();
  await interact(() => byLabel(mounted.container, 'Open file a.ts, 4 B').click());
  await settle();
  return mounted;
};
/** Types as a person does: into the CodeMirror view on screen (the draft hears it only through the editor). */
const viewOf = (container: HTMLElement): EditorView =>
  must(EditorView.findFromDOM(must(container.querySelector<HTMLElement>('.cm-editor'), 'the editor')), 'its view');
const keystroke = async (container: HTMLElement, text: string): Promise<void> => {
  await interact(() => {
    const view = viewOf(container);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  });
  await settle();
};
const typeFirst = async (container: HTMLElement, text: string): Promise<void> => {
  await interact(() => viewOf(container).dispatch({ changes: { from: 0, insert: text } }));
  await settle();
};

/**
 * The conflict view's pane at `width` px (the window stays 1 280 px wide: the pane beside a chat is not the window). happy-dom has no
 * layout, so the merge host reports this width and the test fires the resize an observer would.
 */
const panePx = (width: number) => {
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const putRectBack = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const observer = globalThis.ResizeObserver;
  let size = width;
  const watchers = new Set<(entries: ResizeObserverEntry[]) => void>();
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('kt-fs-merge') ? new DOMRect(0, 0, size, 400) : rect.call(this);
  };
  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      watchers.add(entries => callback(entries, this as unknown as ResizeObserver));
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  return {
    resize: async (next: number): Promise<void> => {
      size = next;
      await interact(() => {
        for (const watcher of watchers) watcher([{ contentRect: { width: next } } as ResizeObserverEntry]);
      });
      await settle();
    },
    restore: (): void => {
      putRectBack();
      globalThis.ResizeObserver = observer;
    },
  };
};

describe('the Edit button', () => {
  it('is offered only when the daemon sent a version', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\n' } };
    const view = scope();
    const mounted = await openA(view);
    try {
      expect(mounted.container.querySelector('[data-fs-edit]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('stays, inert, with the daemon’s reason when the file cannot be edited, and says it when pressed (a phone has no tooltip)', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\n', readOnly: 'too-large' } };
    const view = scope();
    const mounted = await openA(view);
    try {
      const button = must(mounted.container.querySelector<HTMLElement>('[data-fs-edit]'), 'the Edit button');
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.getAttribute('title')).toContain('too large');
      await interact(() => button.click());
      await settle();
      expect(mounted.container.textContent).toContain('too large to edit');
      expect(mounted.container.querySelector('.cm-content')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('editing and saving', () => {
  it('Edit opens the editor on the text; typing says "Unsaved changes"; Save sends against the read version', async () => {
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      expect(mounted.container.querySelector('.cm-content')).not.toBeNull();
      expect(mounted.container.querySelector('.cm-content')?.getAttribute('autocorrect')).toBe('off');
      expect(mounted.container.querySelector('.cm-content')?.getAttribute('spellcheck')).toBe('false');
      expect(mounted.container.querySelector('[data-fs-done]')).not.toBeNull();
      await keystroke(mounted.container, 'two\n');
      expect(mounted.container.querySelector('.kt-fs-edit-status')?.textContent).toBe('Unsaved changes');
      await press(mounted.container, '[data-fs-save]');
      expect(sent).toEqual([{ path: 'a.ts', content: 'two\n', version: V1 }]);
      expect(mounted.container.querySelector('.kt-fs-edit-status')?.textContent).toBe('Saved');
      // Nothing left to save: Done leaves the editor.
      await press(mounted.container, '[data-fs-done]');
      expect(mounted.container.querySelector('.cm-content')).toBeNull();
      // The reading view shows what was saved, never the text from before.
      expect(mounted.container.textContent).toContain('two');
      expect(mounted.container.textContent).not.toContain('one');
    } finally {
      await mounted.unmount();
    }
  });

  it('a refusal keeps the text on screen and Save tries again', async () => {
    let round = 0;
    fixture.save = input => {
      sent.push(input);
      round += 1;
      return round === 1 ? new DaemonCallError(403, 'grant_step_up_required', 'confirm') : { version: V2 };
    };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'two\n');
      await press(mounted.container, '[data-fs-save]');
      expect(mounted.container.textContent).toContain('passkey');
      expect(mounted.container.querySelector('.cm-content')).not.toBeNull();
      await press(mounted.container, '[data-fs-save]');
      expect(sent).toHaveLength(2);
      expect(mounted.container.querySelector('.kt-fs-edit-status')?.textContent).toBe('Saved');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a conflict', () => {
  const conflict = (): FsFixture['save'] => input => {
    sent.push(input);
    return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
  };

  it('shows both versions with Use mine, Use theirs and Merge by hand, and keeps the text', async () => {
    fixture.save = conflict();
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'mine\n');
      await press(mounted.container, '[data-fs-save]');
      expect(mounted.container.querySelector('[data-conflict]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-conflict-mine]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-conflict-merge]')).not.toBeNull();
      expect(mounted.container.querySelector('.kt-fs-edit-status')?.textContent).toBe('Changed on disk');
      expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(2);
      expect(draftsFor(view).get('a.ts')?.text).toBe('mine\n');
      // Use theirs throws the typed text away: it asks first, and Keep editing leaves everything as it was.
      await press(mounted.container, '[data-conflict-theirs]');
      expect(document.body.querySelector('[data-discard-words]')).not.toBeNull();
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-keep]'), 'keep').click());
      await settle();
      expect(draftsFor(view).get('a.ts')).toMatchObject({ phase: 'conflict', text: 'mine\n' });
      await press(mounted.container, '[data-conflict-theirs]');
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-confirm]'), 'discard').click());
      await settle();
      expect(mounted.container.querySelector('[data-conflict]')).toBeNull();
      expect(draftsFor(view).get('a.ts')).toMatchObject({ text: 'ferret\n', phase: 'clean' });
    } finally {
      await mounted.unmount();
    }
  });

  it('Use mine saves against the new version', async () => {
    let round = 0;
    fixture.save = input => {
      sent.push(input);
      round += 1;
      return round === 1
        ? new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } })
        : { version: 'c'.repeat(64) };
    };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'mine\n');
      await press(mounted.container, '[data-fs-save]');
      await press(mounted.container, '[data-conflict-mine]');
      expect(sent.map(input => input.version)).toEqual([V1, V2]);
      expect(mounted.container.querySelector('.kt-fs-edit-status')?.textContent).toBe('Saved');
    } finally {
      await mounted.unmount();
    }
  });
});

describe('a deleted file', () => {
  it('says so, keeps the text and offers Copy', async () => {
    fixture.save = input => {
      sent.push(input);
      return new DaemonCallError(404, 'not_found', 'gone');
    };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'mine\n');
      await press(mounted.container, '[data-fs-save]');
      expect(mounted.container.textContent).toContain('was deleted while you were editing');
      expect(mounted.container.textContent).toContain('Copy my text');
      expect(mounted.container.querySelector('.cm-content')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('throwing text away', () => {
  it('Discard with changes asks, and Keep editing keeps the text', async () => {
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'two\n');
      await press(mounted.container, '[data-fs-discard]');
      expect(document.body.querySelector('[data-discard-words]')?.textContent).toContain('a.ts has changes');
      await interact(() =>
        must(document.body.querySelector<HTMLElement>('[data-discard-keep]'), 'Keep editing').click(),
      );
      await settle();
      expect(draftsFor(view).get('a.ts')?.text).toBe('two\n');
      await press(mounted.container, '[data-fs-discard]');
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-confirm]'), 'Discard').click());
      await settle();
      expect(draftsFor(view).get('a.ts')).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });

  it('closing the tab of a file with unsaved text asks, and keeps the tab when the person keeps editing', async () => {
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'two\n');
      await press(mounted.container, '[aria-label="Close a.ts"]');
      expect(document.body.querySelector('[data-discard-words]')).not.toBeNull();
      await interact(() =>
        must(document.body.querySelector<HTMLElement>('[data-discard-keep]'), 'Keep editing').click(),
      );
      await settle();
      expect(mounted.container.querySelector('[aria-label="Open files"]')).not.toBeNull();
      expect(draftsFor(view).get('a.ts')?.text).toBe('two\n');
      await press(mounted.container, '[aria-label="Close a.ts"]');
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-confirm]'), 'Discard').click());
      await settle();
      expect(mounted.container.querySelector('[aria-label="Open files"]')).toBeNull();
      expect(draftsFor(view).get('a.ts')).toBeUndefined();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('what the review found', () => {
  const two = (): void => {
    fixture.listings = {
      '': {
        entries: [
          { name: 'a.ts', type: 'file', size: 4 },
          { name: 'b.ts', type: 'file', size: 4 },
        ],
      },
    };
    fixture.files = {
      'a.ts': { path: 'a.ts', content: 'AAA\n', version: V1 },
      'b.ts': { path: 'b.ts', content: 'BBB\n', version: V1 },
    };
  };

  it('keeps two files in edit apart: a keystroke in one never lands in the other', async () => {
    two();
    const view = scope();
    const mounted = await mount(<FilesTab scope={view} />);
    await settle();
    try {
      await interact(() => byLabel(mounted.container, 'Open file a.ts, 4 B').click());
      await settle();
      await press(mounted.container, '[data-fs-edit]');
      await typeFirst(mounted.container, 'x');
      await interact(() => byLabel(mounted.container, 'Back to the file list').click());
      await settle();
      await interact(() => byLabel(mounted.container, 'Open file b.ts, 4 B').click());
      await settle();
      await press(mounted.container, '[data-fs-edit]');
      expect(mounted.container.querySelector('.cm-content')?.textContent).toContain('BBB');
      await typeFirst(mounted.container, 'y');
      expect(draftsFor(view).get('a.ts')?.text).toBe('xAAA\n');
      expect(draftsFor(view).get('b.ts')?.text).toBe('yBBB\n');
      // Back to a.ts: its editor shows a's text, and a save sends a's text with a's version.
      await press(mounted.container, '[aria-label="Show a.ts"]');
      expect(mounted.container.querySelector('.cm-content')?.textContent).toContain('xAAA');
      await press(mounted.container, '[data-fs-save]');
      expect(sent).toEqual([{ path: 'a.ts', content: 'xAAA\n', version: V1 }]);
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps a CRLF file CRLF: one typed character does not rewrite every line ending', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\r\ntwo\r\n', version: V1 } };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await typeFirst(mounted.container, 'x');
      await press(mounted.container, '[data-fs-save]');
      expect(sent[0]?.content).toBe('xone\r\ntwo\r\n');
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps a CRLF file CRLF when LF text is pasted into it too', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\r\ntwo\r\n', version: V1 } };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await typeFirst(mounted.container, 'a\nb\n');
      await press(mounted.container, '[data-fs-save]');
      expect(sent[0]?.content).toBe('a\r\nb\r\none\r\ntwo\r\n');
    } finally {
      await mounted.unmount();
    }
  });

  it('draws the conflict as one column on a phone, with the same buttons and the same text kept', async () => {
    const pane = panePx(360);
    fixture.save = input => {
      sent.push(input);
      return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
    };
    const view = scope();
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'mine\n');
      await press(mounted.container, '[data-fs-save]');
      expect(mounted.container.querySelector('[data-phone]')).not.toBeNull();
      expect(mounted.container.querySelector('.cm-mergeViewEditors')).toBeNull();
      expect(mounted.container.querySelector('.cm-content')?.textContent).toContain('mine');
      await press(mounted.container, '[data-conflict-merge]');
      await interact(() => viewOf(mounted.container).dispatch({ changes: { from: 0, insert: 'x' } }));
      expect(draftsFor(view).get('a.ts')?.text).toBe('xmine\n');
    } finally {
      pane.restore();
      await mounted.unmount();
    }
  });

  describe.each([
    ['Keep mine', 'accept', 'mine\n'],
    ['Use theirs', 'reject', 'ferret\n'],
  ] as const)('the phone merge button "%s"', (words, name, text) => {
    it('says so, is a thumb high, and leaves exactly that text', async () => {
      const pane = panePx(360);
      fixture.save = input => {
        sent.push(input);
        return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
      };
      const view = scope();
      const mounted = await openA(view);
      try {
        await press(mounted.container, '[data-fs-edit]');
        await keystroke(mounted.container, 'mine\n');
        await press(mounted.container, '[data-fs-save]');
        await press(mounted.container, '[data-conflict-merge]');
        const button = must(
          mounted.container.querySelector<HTMLButtonElement>(`.cm-chunkButtons button[name="${name}"]`),
          words,
        );
        expect(button.textContent).toBe(words);
        await interact(() => button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
        await settle();
        expect(draftsFor(view).get('a.ts')?.text).toBe(text);
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });
  });

  describe('the layout follows the pane, not the window (1 280 px wide here)', () => {
    const toConflict = async (view: ReturnType<typeof scope>): Promise<Mounted> => {
      fixture.save = input => {
        sent.push(input);
        return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
      };
      const mounted = await openA(view);
      await press(mounted.container, '[data-fs-edit]');
      await keystroke(mounted.container, 'mine\n');
      await press(mounted.container, '[data-fs-save]');
      return mounted;
    };

    it.each([
      [380, 'one column', 0],
      [639, 'one column', 0],
      [640, 'two columns', 2],
      [1_000, 'two columns', 2],
    ])('a pane %i px wide draws %s', async (width, _words, columns) => {
      const pane = panePx(width);
      const mounted = await toConflict(scope());
      try {
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(columns);
        expect(mounted.container.querySelector('[data-phone]') !== null).toBe(columns === 0);
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });

    it('follows a resize (Expand, then back) and keeps the typed text and the choices made', async () => {
      const pane = panePx(380);
      const view = scope();
      const mounted = await toConflict(view);
      try {
        await press(mounted.container, '[data-conflict-merge]');
        await interact(() => viewOf(mounted.container).dispatch({ changes: { from: 0, insert: 'typed ' } }));
        await interact(() =>
          must(
            mounted.container.querySelector<HTMLButtonElement>('.cm-chunkButtons button[name="reject"]'),
            'Use theirs',
          ).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
        );
        await settle();
        const chosen = draftsFor(view).get('a.ts')?.text;
        expect(chosen).toBe('ferret\n');
        await interact(() => viewOf(mounted.container).dispatch({ changes: { from: 0, insert: 'more ' } }));
        expect(draftsFor(view).get('a.ts')?.text).toBe('more ferret\n');

        await pane.resize(1_000);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(2);
        expect(draftsFor(view).get('a.ts')?.text).toBe('more ferret\n');
        expect(mounted.container.querySelector('.cm-mergeViewEditor .cm-content')?.textContent).toContain(
          'more ferret',
        );

        await pane.resize(380);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(0);
        expect(mounted.container.querySelector('.cm-content')?.textContent).toContain('more ferret');
        expect(draftsFor(view).get('a.ts')?.text).toBe('more ferret\n');
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });

    it('keeps undo across a resize, so a wrong "Use theirs" can still be taken back, and the keyboard stays in the text', async () => {
      const pane = panePx(380);
      const view = scope();
      const mounted = await toConflict(view);
      try {
        await press(mounted.container, '[data-conflict-merge]');
        await interact(() =>
          must(
            mounted.container.querySelector<HTMLButtonElement>('.cm-chunkButtons button[name="reject"]'),
            'Use theirs',
          ).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
        );
        await settle();
        expect(draftsFor(view).get('a.ts')?.text).toBe('ferret\n');
        await interact(() => viewOf(mounted.container).focus());

        await pane.resize(1_000);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(2);
        expect(mounted.container.querySelector('.cm-mergeViewEditor .cm-content')).toBe(document.activeElement);
        await interact(() => undo(viewOf(mounted.container)));
        expect(draftsFor(view).get('a.ts')?.text).toBe('mine\n');

        await pane.resize(380);
        await interact(() => viewOf(mounted.container).dispatch({ changes: { from: 0, insert: 'x' } }));
        await pane.resize(1_000);
        await interact(() => undo(viewOf(mounted.container)));
        expect(draftsFor(view).get('a.ts')?.text).toBe('mine\n');
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });

    it('puts the cursor back where it was when the view is rebuilt, so what is typed next lands in the same place', async () => {
      const pane = panePx(380);
      const view = scope();
      const mounted = await toConflict(view);
      try {
        await press(mounted.container, '[data-conflict-merge]');
        await interact(() => {
          const own = viewOf(mounted.container);
          own.dispatch({ selection: { anchor: 4 } });
          own.focus();
        });
        await pane.resize(1_000);
        await interact(() => {
          const own = viewOf(mounted.container);
          own.dispatch(own.state.replaceSelection('Z'));
        });
        expect(draftsFor(view).get('a.ts')?.text).toBe('mineZ\n');
        await pane.resize(380);
        await interact(() => {
          const own = viewOf(mounted.container);
          own.dispatch(own.state.replaceSelection('Y'));
        });
        expect(draftsFor(view).get('a.ts')?.text).toBe('mineZY\n');
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });

    it('does not flip back and forth around the line (a scrollbar appearing is a few pixels)', async () => {
      const pane = panePx(700);
      const mounted = await toConflict(scope());
      try {
        await pane.resize(630);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(0);
        await pane.resize(650);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(0);
        await pane.resize(660);
        expect(mounted.container.querySelectorAll('.cm-mergeViewEditor')).toHaveLength(2);
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });

    it('names the two-column arrow for what it does: Use theirs', async () => {
      const pane = panePx(1_000);
      const mounted = await toConflict(scope());
      try {
        await press(mounted.container, '[data-conflict-merge]');
        const arrows = [...mounted.container.querySelectorAll<HTMLElement>('.cm-merge-revert button')];
        expect(arrows.length).toBeGreaterThan(0);
        for (const arrow of arrows) {
          expect(arrow.getAttribute('aria-label')).toBe('Use theirs');
          expect(arrow.getAttribute('title')).toBe('Use theirs');
        }
      } finally {
        pane.restore();
        await mounted.unmount();
      }
    });
  });

  it('keeps Merge by hand and its Back across a remount of the pane', async () => {
    fixture.save = input => {
      sent.push(input);
      return new DaemonCallError(409, 'changed', 'changed', { current: { content: 'ferret\n', version: V2 } });
    };
    const view = scope();
    const first = await openA(view);
    try {
      await press(first.container, '[data-fs-edit]');
      await keystroke(first.container, 'mine\n');
      await press(first.container, '[data-fs-save]');
      await press(first.container, '[data-conflict-merge]');
      expect(first.container.querySelector('[data-conflict-back]')).not.toBeNull();
      expect(draftsFor(view).get('a.ts')?.beforeMerge).toBe('mine\n');
    } finally {
      await first.unmount();
    }
    const second = await mount(<FilesTab scope={view} />);
    await settle();
    try {
      await interact(() => byLabel(second.container, 'Show a.ts').click());
      await settle();
      // Still merging, and Back still returns the person's own words.
      expect(second.container.querySelector('[data-conflict-back]')).not.toBeNull();
      await interact(() => draftsFor(view).type('a.ts', 'half merged\n'));
      await press(second.container, '[data-conflict-back]');
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-confirm]'), 'Discard').click());
      await settle();
      expect(draftsFor(view).get('a.ts')?.text).toBe('mine\n');
      expect(second.container.querySelector('[data-conflict-merge]')).not.toBeNull();
    } finally {
      await second.unmount();
    }
  });

  it("shows an inert Edit with the grant's words, before any typing, on a device that may read but not change files", async () => {
    const view = scope();
    const mounted = await mount(
      <WithViewPlace
        place={
          {
            daemon: 'alpha',
            machine: 'Alpha',
            authority: () => ({ kind: 'refused', refusal: 'device-not-granted' }),
          } as never
        }
      >
        <FilesTab scope={view} />
      </WithViewPlace>,
    );
    await settle();
    try {
      await interact(() => byLabel(mounted.container, 'Open file a.ts, 4 B').click());
      await settle();
      const button = must(mounted.container.querySelector<HTMLElement>('[data-fs-edit]'), 'the Edit button');
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.getAttribute('title')).toContain('--configure');
      expect(mounted.container.querySelector('.cm-content')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('does not offer to edit a file whose line endings an editor could not give back exactly', async () => {
    fixture.files = { 'a.ts': { path: 'a.ts', content: 'one\r\ntwo\n', version: V1 } };
    const view = scope();
    const mounted = await openA(view);
    try {
      const button = must(mounted.container.querySelector<HTMLElement>('[data-fs-edit]'), 'the Edit button');
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.getAttribute('title')).toContain('line endings');
    } finally {
      await mounted.unmount();
    }
  });

  it('finds the draft again after the pane is gone: its tab comes back, with the text', async () => {
    const view = scope();
    const first = await openA(view);
    try {
      await press(first.container, '[data-fs-edit]');
      await typeFirst(first.container, 'x');
    } finally {
      await first.unmount();
    }
    resetFilesTabStates();
    const second = await mount(<FilesTab scope={view} />);
    await settle();
    try {
      expect(second.container.querySelector('[aria-label="Show a.ts"]')).not.toBeNull();
      expect(draftsFor(view).get('a.ts')?.text).toBe('xone\n');
    } finally {
      await second.unmount();
    }
  });

  it('counts a file as unsaved while its save is HELD OPEN and the person typed back to the old text, and closing waits for the answer', async () => {
    let answer: ((value: { version: string }) => void) | undefined;
    fixture.save = input => {
      sent.push(input);
      return new Promise<{ version: string }>(resolve => {
        answer = resolve;
      });
    };
    const view = scope();
    const drafts = draftsFor(view);
    const mounted = await openA(view);
    try {
      await press(mounted.container, '[data-fs-edit]');
      await typeFirst(mounted.container, 'x');
      await press(mounted.container, '[data-fs-save]');
      expect(drafts.get('a.ts')?.phase).toBe('saving');
      await keystroke(mounted.container, 'one\n');
      expect(drafts.get('a.ts')).toMatchObject({ phase: 'saving', text: 'one\n', base: 'one\n' });
      expect(drafts.unsavedPaths()).toEqual(['a.ts']);
      // Discard is off while the request is on its way: it would say the changes are lost when they will land.
      expect(mounted.container.querySelector<HTMLButtonElement>('[data-fs-discard]')?.disabled).toBe(true);
      // Closing the tab does not ask about text that is mid-flight: it waits for the answer, then asks about what is really unsaved.
      await interact(() =>
        must(mounted.container.querySelector<HTMLElement>('[aria-label="Close a.ts"]'), 'close').click(),
      );
      expect(document.body.querySelector('[data-discard-words]')).toBeNull();
      await interact(() => answer?.({ version: V2 }));
      await settle();
      expect(drafts.get('a.ts')).toMatchObject({ phase: 'dirty', text: 'one\n', base: 'xone\n' });
      expect(document.body.querySelector('[data-discard-words]')).not.toBeNull();
      await interact(() => must(document.body.querySelector<HTMLElement>('[data-discard-keep]'), 'keep').click());
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the plain text box (the editor chunk could not load)', () => {
  it('hands a CRLF file back with CRLF, one keystroke never rewrites every ending', async () => {
    const registry = new DraftRegistry();
    registry.begin(scope(), 'a.ts', 'one\r\ntwo\r\n', V1);
    const mounted = await mount(<PlainEditor registry={registry} path="a.ts" />);
    try {
      const box = must(mounted.container.querySelector<HTMLTextAreaElement>('textarea'), 'the text box');
      await interact(() => {
        // A text box's value has LF only, whatever the file had.
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        set?.call(box, 'xone\ntwo\n');
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(registry.get('a.ts')?.text).toBe('xone\r\ntwo\r\n');
    } finally {
      registry.drop('a.ts');
      await mounted.unmount();
    }
  });
});

describe('the question before text is thrown away', () => {
  it('is answered "keep" when the pane unmounts with it open, so a close is never held for ever', async () => {
    let asked: Promise<boolean> | undefined;
    const Probe = () => {
      const ask = useDiscardAsk();
      asked ??= ask.ask(['a.ts']);
      return ask.element;
    };
    const mounted = await mount(<Probe />);
    await mounted.unmount();
    expect(await asked).toBe(false);
  });
});
