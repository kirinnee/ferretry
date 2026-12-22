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
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button } from '@ferretry/app';
import { Dialog } from '@ferretry/app/ui';
import type { DraftRegistry } from './file-drafts.ts';
import { canSave, type EditState, hasUnsaved, phaseWords, unsavedQuestion } from './file-edit-model.ts';
import { Loading, Note } from './files-views.tsx';

// Each is its own chunk: the page's start bundle holds neither CodeMirror nor the merge view.
const FileEditor = lazy(() => import('./file-editor.tsx'));
const FileMerge = lazy(() => import('./file-merge.tsx'));

/** The draft of one path, redrawn when its phase changes (typing inside a phase redraws nobody). */
export const useDraft = (registry: DraftRegistry, path: string): EditState | undefined =>
  useSyncExternalStore(registry.subscribe, () => registry.snapshot().drafts.get(path));

/** A chunk that cannot be fetched (offline, or a deploy removed it) says so and offers another try; the text is not at risk. */
class ChunkBoundary extends Component<
  { readonly children: ReactNode; readonly onLeave: () => void },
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
    if (!this.state.failed) return this.props.children;
    return (
      <Note tone="err" role="alert">
        <span>The editor could not be loaded. Nothing was changed.</span>
        <button
          type="button"
          className="kt-btn kt-btn--sm kt-fs-retry"
          onClick={() => this.setState({ failed: false })}
        >
          Try again
        </button>
        <button type="button" className="kt-btn kt-btn--sm" onClick={this.props.onLeave}>
          Back to reading
        </button>
      </Note>
    );
  }
}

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
}

/** The Edit control of the file bar: pressable, or present and inert with the reason as its tooltip, its name and, pressed, a note. */
export const EditButton = ({ onPress, why }: EditButtonProps) => (
  <button
    type="button"
    className="kt-fs-icon-button"
    onClick={onPress}
    aria-disabled={why === undefined ? undefined : true}
    data-inert={why === undefined ? undefined : 'true'}
    aria-label={why === undefined ? 'Edit this file' : `Cannot edit this file. ${why}`}
    title={why ?? 'Edit'}
    data-fs-edit=""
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
  /** Leave the editor (the draft is dropped; the reading view re-reads). */
  readonly onLeave: () => void;
  readonly discardAsk: DiscardAsk;
}

/** The bar while editing: what is happening, then Discard and Save, or Done when there is nothing to save. */
export const EditActions = ({ registry, path, state, onLeave, discardAsk }: EditActionsProps) => {
  const unsaved = hasUnsaved(state);
  const words = phaseWords(state);
  const label = BAR_WORDS[state.phase];
  const discard = async (): Promise<void> => {
    if (unsaved && !(await discardAsk.ask([path]))) return;
    registry.drop(path);
    onLeave();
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
          <button type="button" className="kt-btn kt-btn--sm" onClick={() => void discard()} data-fs-discard="">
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
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-fs-done=""
          onClick={() => {
            registry.drop(path);
            onLeave();
          }}
        >
          Done
        </Button>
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
  onLeave,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
  readonly autoFocus: boolean;
  readonly onLeave: () => void;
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
    return <ConflictView registry={registry} path={path} state={state} onLeave={onLeave} />;
  return (
    <>
      {note}
      <ChunkBoundary
        onLeave={() => {
          registry.drop(path);
          onLeave();
        }}
      >
        <Suspense fallback={<Loading what="the editor" kind="page" />}>
          <div className="kt-fs-code scroll-thin" data-edit-frame="">
            <FileEditor
              path={path}
              // Read when the editor mounts, from the registry (the snapshot can be a keystroke behind).
              initial={registry.get(path)?.text ?? state.text}
              onChange={text => registry.type(path, text)}
              onSave={() => void registry.save(path)}
              autoFocus={autoFocus}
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
  onLeave,
}: {
  readonly registry: DraftRegistry;
  readonly path: string;
  readonly state: EditState;
  readonly onLeave: () => void;
}) => {
  const [merging, setMerging] = useState(false);
  const merged = useRef(state.text);
  const theirs = state.theirs ?? null;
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
                <button type="button" className="kt-btn kt-btn--sm" onClick={() => setMerging(false)}>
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
                  onClick={() => registry.keepTheirs(path)}
                >
                  Use theirs
                </button>
                <button
                  type="button"
                  className="kt-btn kt-btn--sm"
                  data-conflict-merge=""
                  onClick={() => {
                    merged.current = registry.get(path)?.text ?? state.text;
                    setMerging(true);
                  }}
                >
                  Merge by hand
                </button>
              </>
            )}
          </div>
          <ChunkBoundary onLeave={onLeave}>
            <Suspense fallback={<Loading what="both versions" kind="page" />}>
              <FileMerge
                key={merging ? 'merge' : 'view'}
                path={path}
                mine={merging ? merged.current : (registry.get(path)?.text ?? state.text)}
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
