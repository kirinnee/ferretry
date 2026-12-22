/**
 * THE CONFLICT VIEW'S TEXT: the person's text and the file as it is now, side by side (stacked on a phone, in `files.css`),
 * with what differs marked. `@codemirror/merge` is loaded only when a conflict happens (`React.lazy` in `file-edit-panel.tsx`).
 *
 * In a narrow pane (under {@link NARROW_PANE_PX}, measured on the pane itself: a phone, or the side panel beside a chat on a desktop) the two columns are one: the person's text with what is on disk now drawn into it, deleted lines in
 * red (`unifiedMergeView`). Side by side cannot be stacked: its two editors keep their rows aligned by measuring each other, and stacked
 * they chase each other's height without end.
 *
 * Both sides are read-only until "Merge by hand": then the person's side is editable and every changed block can be pulled in
 * from the other side. The text on the left is reported on every change, and it is the one text a "Save merged" saves.
 */
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { historyField } from '@codemirror/commands';
import { Compartment, type EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { separatorOf } from './file-edit-model.ts';
import { editorKit, languageFor } from './file-editor-kit.ts';
import { blockButton } from './merge-buttons.ts';

export interface FileMergeProps {
  readonly path: string;
  /** The person's text. */
  readonly mine: string;
  /** The file as it is now. */
  readonly theirs: string;
  /** True: the person's side is editable and offers to pull each change in. */
  readonly merging: boolean;
  /** The person's side changed (only while `merging`). */
  readonly onMine: (text: string) => void;
}

/** Under this width of the pane two columns of about half each cut the changed part of a line off: one column is drawn instead. */
export const NARROW_PANE_PX = 640;
/** Back to two columns only a little above that, so a scrollbar appearing in the pane (the other layout is taller) does not flip it back and forth. */
const WIDE_AGAIN_PX = NARROW_PANE_PX + 16;

/** Whether a pane `width` px wide is narrow, given whether it was. A width of 0 (hidden, or nothing to measure) changes nothing. */
export const isNarrowPane = (width: number, was: boolean): boolean =>
  width <= 0 ? was : width < (was ? WIDE_AGAIN_PX : NARROW_PANE_PX);

/** Whether the PANE this fills is narrow, following it as it is resized (the Expand button, a rotation, the chat beside it opening). */
const useNarrowPane = (pane: React.RefObject<HTMLElement | null>): boolean | undefined => {
  const [narrow, setNarrow] = useState<boolean | undefined>(undefined);
  useLayoutEffect(() => {
    const element = pane.current;
    if (element === null) return;
    const measured = (width: number): void => setNarrow(was => isNarrowPane(width, was ?? false));
    measured(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(entries => measured(entries[0]?.contentRect.width ?? 0));
    watch.observe(element);
    return () => watch.disconnect();
  }, [pane]);
  return narrow;
};

export default function FileMerge({ path, mine, theirs, merging, onMine }: FileMergeProps) {
  const host = useRef<HTMLDivElement>(null);
  const report = useRef(onMine);
  report.current = onMine;
  // The person's text as of now: a change of layout (a rotation) builds the view again from it, never from the first text.
  const latest = useRef(mine);
  // Undo outlives the layout too: the person's undo history, and whether the editor had the keyboard, are carried to the view that replaces it.
  const history = useRef<unknown>(undefined);
  const focused = useRef(false);
  const cursor = useRef<EditorSelection | undefined>(undefined);
  // Undefined until the pane has been measured: nothing is built twice. `phone` below is the one-column layout, whatever the screen.
  const narrow = useNarrowPane(host);
  const phone = narrow === true;

  useEffect(() => {
    const element = host.current;
    if (element === null || narrow === undefined) return;
    const file = path;
    const left = latest.current;
    const right = theirs;
    const edit = merging;
    const language = new Compartment();
    const kept = history.current;
    // Where the cursor was: a view that gets the keyboard without it would write what is typed at the top of the text.
    const selection =
      cursor.current !== undefined && cursor.current.ranges.every(range => range.to <= left.length)
        ? cursor.current
        : undefined;
    const mineKit = (label: string): Extension => [
      kept === undefined ? [] : historyField.init(() => kept as never),
      editorKit({
        label,
        ...(separatorOf(left) === undefined ? {} : { joinWith: separatorOf(left) }),
        readOnly: !edit,
        ...(edit
          ? {
              onChange: (text: string) => {
                latest.current = text;
                report.current(text);
              },
            }
          : {}),
      }),
    ];
    // A destroyed view takes its undo history and its focus with it: both are noted first, and given back below.
    const leave = (own: EditorView): void => {
      history.current = own.state.field(historyField, false);
      focused.current = own.hasFocus;
      cursor.current = own.state.selection;
    };
    const arrive = (own: EditorView): void => {
      if (!focused.current) return;
      focused.current = false;
      own.focus();
    };
    let live = true;
    const colour = (apply: (extension: Extension) => void): void => {
      void languageFor(file).then(extension => {
        if (live && extension !== null) apply(language.reconfigure(extension) as never);
      });
    };
    if (phone) {
      const view = new EditorView({
        parent: element,
        doc: left,
        ...(selection === undefined ? {} : { selection }),
        extensions: [
          mineKit(`Your text of ${file}, with the file as it is now drawn in`),
          language.of([]),
          unifiedMergeView({
            original: right,
            highlightChanges: true,
            gutter: true,
            mergeControls: edit ? blockButton : false,
            collapseUnchanged: { margin: 3, minSize: 6 },
          }),
        ],
      });
      colour(effect => view.dispatch({ effects: effect as never }));
      arrive(view);
      return () => {
        live = false;
        leave(view);
        view.destroy();
      };
    }
    const view = new MergeView({
      parent: element,
      a: {
        doc: left,
        ...(selection === undefined ? {} : { selection }),
        extensions: [
          mineKit(`Your text of ${file}`),
          language.of([]),
          // The library's own words for the arrow between the columns; here it takes the other side's lines, which the one-column view calls this.
          EditorState.phrases.of({ 'Revert this chunk': 'Use theirs' }),
        ],
      },
      b: {
        doc: right,
        extensions: [
          editorKit({
            label: `${file} as it is now`,
            readOnly: true,
            ...(separatorOf(right) === undefined ? {} : { joinWith: separatorOf(right) }),
          }),
          language.of([]),
        ],
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
      ...(edit ? { revertControls: 'b-to-a' as const } : {}),
    });
    view.a.dom.parentElement?.setAttribute('data-label', 'Yours');
    view.b.dom.parentElement?.setAttribute('data-label', 'On disk now');
    colour(effect => {
      view.a.dispatch({ effects: effect as never });
      view.b.dispatch({ effects: effect as never });
    });
    arrive(view.a);
    return () => {
      live = false;
      leave(view.a);
      view.destroy();
    };
  }, [narrow, phone, path, theirs, merging]);

  return (
    <>
      {phone ? (
        <p className="kt-fs-merge-legend">
          Your text. Red lines are on disk now and not in your text; green lines are yours.
        </p>
      ) : null}
      <div
        ref={host}
        className="kt-fs-merge kt-fs-code"
        data-merging={merging || undefined}
        data-phone={phone || undefined}
      />
    </>
  );
}
