/**
 * THE EDITOR SCREEN'S PARTS THAT ARE NOT THE TEXT AREA: the bar's controls, the conflict view, the "deleted" notice and the
 * question that guards discarding. Drawn from `file-edit-model.ts`'s state; every press goes to the registry
 * (`file-drafts.ts`). CodeMirror itself is loaded only here, when a person presses Edit or a conflict needs two versions.
 */
import { Check, Copy, Pencil } from 'lucide-react';
import {
  Component,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button } from '@ferretry/app';
import { Dialog } from '@ferretry/app/ui';
import type { DraftRegistry } from './file-drafts.ts';
import {
  canSave,
  type EditState,
  followedWords,
  hasUnsaved,
  OVERLAP_WORDS,
  phaseWords,
  separatorOf,
  unsavedQuestion,
} from './file-edit-model.ts';
import { UnkeptNote } from './file-draft-notice.tsx';
import { Loading, Note } from './files-views.tsx';

// Each is its own chunk: the page's start bundle holds neither CodeMirror nor the merge view.
const FileEditor = lazy(() => import('./file-editor.tsx'));
const FileMerge = lazy(() => import('./file-merge.tsx'));

/** The draft of one path, redrawn when its phase changes (typing inside a phase redraws nobody). */
export const useDraft = (registry: DraftRegistry, path: string): EditState | undefined =>
  useSyncExternalStore(registry.subscribe, () => registry.snapshot().drafts.get(path));

/**
 * A chunk that cannot be fetched (offline, or a deploy removed it) shows `fallback` instead: the same text, as plain text the
 * person can still type in, copy and save. A retry is not offered: `React.lazy` caches a rejection and so does the browser for the
 * same address, so "Try again" could never work. The text is never at risk, and the next time the editor is opened it loads.
 */
class ChunkBoundary extends Component<
  { readonly children: ReactNode; readonly fallback: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('the editor could not load', error, info.componentStack);
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** A text box's LF breaks, written back with the file's own separator. */
const toSeparator = (value: string, separator: string | undefined): string =>
  separator === undefined ? value : value.replace(/\r?\n/gu, separator);

/** The editor's fallback: a plain text box on the same draft (no highlighting, no search), so nothing typed depends on a chunk. */
export const PlainEditor = ({ registry, path }: { readonly registry: DraftRegistry; readonly path: string }) => {
  const separator = separatorOf(registry.get(path)?.base ?? '');
  const box = useRef<HTMLTextAreaElement>(null);
  // A change from disk replaces what the box holds (it has no cursor or history worth keeping, and the registry already has the text).
  useEffect(
    () =>
      registry.attachEditor(path, {
        busy: () => false,
        apply: ({ text, mine }) => {
          if (box.current === null || toSeparator(box.current.value, separator) !== mine) return false;
          box.current.value = text.replaceAll('\r\n', '\n');
          return true;
        },
      }),
    [registry, path, separator],
  );
  return (
    <>
      <Note tone="warn" role="status">
        The full editor could not be loaded, so this is a plain text box. Your text is kept and Save works as usual.
      </Note>
      <textarea
        ref={box}
        className="kt-fs-plain"
        aria-label={`Editing ${path}`}
        defaultValue={registry.get(path)?.text ?? ''}
        // A text box's value always has LF: a CRLF file gets its CRLF back, so one keystroke never rewrites every ending.
        onChange={event => registry.type(path, toSeparator(event.currentTarget.value, separator))}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        wrap="off"
      />
    </>
  );
};

/** The conflict view's fallback: both texts as read-only plain text; Use mine and Use theirs still work. */
const PlainTexts = ({ mine, theirs }: { readonly mine: string; readonly theirs: string }) => (
  <>
    <Note tone="warn" role="status">
      The side-by-side view could not be loaded, so both versions are shown as plain text. Use mine and Use theirs still
      work.
    </Note>
    <div className="kt-fs-plain-pair">
      <label>
        <span>Yours</span>
        <textarea className="kt-fs-plain" readOnly value={mine} spellCheck={false} wrap="off" />
      </label>
      <label>
        <span>On disk now</span>
        <textarea className="kt-fs-plain" readOnly value={theirs} spellCheck={false} wrap="off" />
      </label>
    </div>
  </>
);

export interface DiscardAsk {
  /** Settles `true` to discard, `false` to keep editing. */
  readonly ask: (paths: readonly string[]) => Promise<boolean>;
  readonly element: ReactNode;
}

/**
 * THE QUESTION BEFORE TEXT IS THROWN AWAY. Unlike the shared close question it ignores the device setting that turns asks
 * off: that setting is about closing a tab somebody is using, and this is about words a person typed.
 */
export const useDiscardAsk = (): DiscardAsk => {
  const [asking, setAsking] = useState<readonly string[] | null>(null);
  const settle = useRef<((discard: boolean) => void) | null>(null);
  const ask = useCallback((paths: readonly string[]): Promise<boolean> => {
    // A second ask while one is open joins it: one dialog, one answer.
    settle.current?.(false);
    return new Promise<boolean>(resolve => {
      settle.current = resolve;
      setAsking(paths);
    });
  }, []);
  // A pane that unmounts with the question open (a rotation across the breakpoint) answers it "keep": a promise nobody settles would
  // hold the tab's close for ever.
  useEffect(
    () => () => {
      settle.current?.(false);
      settle.current = null;
    },
    [],
  );
  const answer = useCallback((discard: boolean): void => {
    const resolve = settle.current;
    settle.current = null;
    setAsking(null);
    resolve?.(discard);
  }, []);
  const words = asking === null ? null : unsavedQuestion(asking);
  const element = useMemo(
    () => (
      <Dialog
        open={asking !== null}
        onClose={() => answer(false)}
        title={words?.title ?? ''}
        width="26rem"
        footer={
          <>
            <Button
              type="button"
              variant="primary"
              data-discard-keep=""
              className="min-h-[44px]"
              onClick={() => answer(false)}
            >
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-discard-confirm=""
              className="min-h-[44px]"
              onClick={() => answer(true)}
            >
              Discard
            </Button>
          </>
        }
      >
        <p className="m-0 text-ui text-fg" data-discard-words="">
          {words?.message}
        </p>
      </Dialog>
    ),
    [answer, asking, words],
  );
  return { ask, element };
};

export interface EditButtonProps {
  /** Pressing it: starts editing, or (when there is a reason) shows the reason, because a phone has no tooltip. */
  readonly onPress: () => void;
  /** Why the file cannot be edited, when it cannot. The control stays, still, with the reason on it. */
  readonly why?: string | undefined;
  /** The machine is being asked (about a kept draft) before editing begins: the press is held, and the control says so. */
  readonly busy?: boolean | undefined;
}

/** The Edit control of the file bar: pressable, or present and inert with the reason as its tooltip, its name and, pressed, a note. */
export const EditButton = ({ onPress, why, busy }: EditButtonProps) => (
  <button
    type="button"
    className="kt-fs-icon-button"
    onClick={onPress}
    aria-disabled={why === undefined ? undefined : true}
    data-inert={why === undefined ? undefined : 'true'}
    aria-label={why === undefined ? 'Edit this file' : `Cannot edit this file. ${why}`}
    title={why ?? 'Edit'}
    data-fs-edit=""
    aria-busy={busy === true ? true : undefined}
    data-busy={busy === true ? 'true' : undefined}
  >
    <Pencil size={17} aria-hidden="true" />
  </button>
);

/** The short word the bar shows for each phase (the long sentence is its tooltip and the notice below). */
const BAR_WORDS: Readonly<Record<EditState['phase'], string>> = {
  clean: '',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  saved: 'Saved',
  conflict: 'Changed on disk',
  gone: 'File deleted',
  refused: 'Unsaved changes',
  offline: 'Unsaved changes',
};

export interface EditActionsProps {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
  readonly discardAsk: DiscardAsk;
}

/** The bar while editing: what is happening, then Discard and Save, or Done when there is nothing to save. */
export const EditActions = ({ registry, path, state, discardAsk }: EditActionsProps) => {
  const unsaved = hasUnsaved(state);
  const words = phaseWords(state);
  const label = BAR_WORDS[state.phase];
  const discard = async (): Promise<void> => {
    if (unsaved && !(await discardAsk.ask([path]))) return;
    registry.drop(path);
  };
  return (
    <>
      <span
        className="kt-fs-edit-status"
        data-phase={state.phase}
        role="status"
        aria-live="polite"
        title={words ?? undefined}
      >
        {state.phase === 'saved' && <Check size={13} aria-hidden="true" />}
        {label}
      </span>
      {unsaved ? (
        <>
          {/* Not while saving: the request is already sent and will land, so "Discard" would say the changes are lost when they are not. */}
          <button
            type="button"
            className="kt-btn kt-btn--sm"
            onClick={() => void discard()}
            disabled={state.phase === 'saving'}
            data-fs-discard=""
          >
            Discard
          </button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-fs-save=""
            busy={state.phase === 'saving'}
            disabled={!canSave(state) && state.phase !== 'saving'}
            onClick={() => void registry.save(path)}
          >
            Save
          </Button>
        </>
      ) : (
        <Button type="button" variant="primary" size="sm" data-fs-done="" onClick={() => registry.drop(path)}>
          Done
        </Button>
      )}
    </>
  );
};

/**
 * What a change from disk did to this draft, said above the editor and OUTSIDE its scroller (a person typing far down the file must
 * still see it): one line that it was merged in (or the text updated), or that it sits on the same lines, with the choice.
 */
export const FollowNotes = ({
  registry,
  path,
  state,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
}) => {
  // One notice at a time: after a merge, a clash says only that nothing was merged (the earlier line would contradict it).
  const words = state.incoming === undefined ? followedWords(state) : null;
  return (
    <>
      {state.incoming !== undefined && (
        <Note tone="warn" role="status">
          <span data-follow-overlap="">{OVERLAP_WORDS}</span>
          <button
            type="button"
            className="kt-btn kt-btn--sm"
            data-follow-choose=""
            onClick={() => registry.seeOverlap(path)}
          >
            Choose which to keep
          </button>
        </Note>
      )}
      {words !== null && (
        <Note role="status">
          <span data-follow-followed={state.followed?.kind}>{words}</span>
        </Note>
      )}
    </>
  );
};

/** What the editing area draws: the text, the conflict, or the deleted-file notice with the text still editable. */
export const EditBody = ({
  registry,
  path,
  state,
  autoFocus,
  discardAsk,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
  readonly autoFocus: boolean;
  readonly discardAsk: DiscardAsk;
}) => {
  const [copied, setCopied] = useState(false);
  const note =
    state.phase === 'refused' || state.phase === 'offline' ? (
      <Note tone="warn" role="status">
        {state.note}
      </Note>
    ) : state.phase === 'gone' ? (
      <Note tone="err" role="alert">
        <span>{phaseWords(state)}</span>
        <button
          type="button"
          className="kt-btn kt-btn--sm"
          onClick={() => {
            const text = registry.get(path)?.text ?? '';
            void navigator.clipboard?.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          <Copy size={13} aria-hidden="true" />
          {copied ? 'Copied' : 'Copy my text'}
        </button>
      </Note>
    ) : null;
  if (state.phase === 'conflict')
    return (
      <>
        <UnkeptNote registry={registry} path={path} />
        <ConflictView registry={registry} path={path} state={state} discardAsk={discardAsk} />
      </>
    );
  return (
    <>
      <UnkeptNote registry={registry} path={path} />
      {note}
      <ChunkBoundary fallback={<PlainEditor registry={registry} path={path} />}>
        <Suspense fallback={<Loading what="the editor" kind="page" />}>
          <div className="kt-fs-code scroll-thin" data-edit-frame="">
            <FileEditor
              path={path}
              // Read when the editor mounts, from the registry (the snapshot can be a keystroke behind).
              initial={() => registry.get(path)?.text ?? state.text}
              onChange={text => registry.type(path, text)}
              onSave={() => void registry.save(path)}
              autoFocus={autoFocus}
              bind={bridge => registry.attachEditor(path, bridge)}
            />
          </div>
        </Suspense>
      </ChunkBoundary>
    </>
  );
};

const ConflictView = ({
  registry,
  path,
  state,
  discardAsk,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
  readonly discardAsk: DiscardAsk;
}) => {
  // Merging by hand is a fact of the draft (it remembers the person's own text), so it survives a remount of this pane.
  const original = state.beforeMerge;
  const merging = original !== undefined;
  const merged = useRef(registry.get(path)?.text ?? state.text);
  const theirs = state.theirs ?? null;
  const back = async (): Promise<void> => {
    const now = registry.get(path)?.text ?? original ?? '';
    if (now !== original && !(await discardAsk.ask([path]))) return;
    registry.mergeBack(path);
    merged.current = original ?? merged.current;
  };
  const mine = registry.get(path)?.text ?? state.text;
  // Their text replaces everything typed: asked first unless the two are the same text.
  const keepTheirs = async (): Promise<void> => {
    if (theirs !== null && (registry.get(path)?.text ?? '') !== theirs.content && !(await discardAsk.ask([path])))
      return;
    registry.keepTheirs(path);
  };
  return (
    <div className="kt-fs-conflict" data-conflict="">
      <Note tone="warn" role="alert">
        {phaseWords(state)} Choose which text to keep.
      </Note>
      {theirs === null ? (
        <Loading what="the file as it is now" kind="page" />
      ) : (
        <>
          <div className="kt-fs-conflict-actions" role="toolbar" aria-label="Resolve the conflict">
            {merging ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-conflict-save-merged=""
                  onClick={() => void registry.saveMerged(path, merged.current)}
                >
                  Save merged
                </Button>
                <button type="button" className="kt-btn kt-btn--sm" data-conflict-back="" onClick={() => void back()}>
                  Back
                </button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-conflict-mine=""
                  onClick={() => void registry.keepMine(path)}
                >
                  Use mine
                </Button>
                <button
                  type="button"
                  className="kt-btn kt-btn--sm"
                  data-conflict-theirs=""
                  onClick={() => void keepTheirs()}
                >
                  Use theirs
                </button>
                {/* The phone has no room to pull a block across; it can still type in the merge, and Use theirs keeps theirs whole. */}
                <button
                  type="button"
                  className="kt-btn kt-btn--sm"
                  data-conflict-merge=""
                  onClick={() => {
                    merged.current = registry.get(path)?.text ?? state.text;
                    registry.startMerge(path);
                  }}
                >
                  Merge by hand
                </button>
              </>
            )}
          </div>
          <ChunkBoundary fallback={<PlainTexts mine={mine} theirs={theirs.content} />}>
            <Suspense fallback={<Loading what="both versions" kind="page" />}>
              <FileMerge
                key={merging ? 'merge' : 'view'}
                path={path}
                mine={merging ? merged.current : mine}
                theirs={theirs.content}
                merging={merging}
                onMine={text => {
                  merged.current = text;
                  // Kept in the draft as it is typed: leaving the pane mid-merge must not lose it.
                  registry.type(path, text);
                }}
              />
            </Suspense>
          </ChunkBoundary>
        </>
      )}
    </div>
  );
};
