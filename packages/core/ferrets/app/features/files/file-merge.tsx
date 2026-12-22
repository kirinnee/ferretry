/**
 * THE CONFLICT VIEW'S TEXT: the person's text and the file as it is now, side by side (stacked on a phone, in `files.css`),
 * with what differs marked. `@codemirror/merge` is loaded only when a conflict happens (`React.lazy` in `file-edit-panel.tsx`).
 *
 * On a phone (narrower than 768 px) the two columns are one: the person's text with what is on disk now drawn into it, deleted lines in
 * red (`unifiedMergeView`). Side by side cannot be stacked: its two editors keep their rows aligned by measuring each other, and stacked
 * they chase each other's height without end.
 *
 * Both sides are read-only until "Merge by hand": then the person's side is editable and every changed block can be pulled in
 * from the other side. The text on the left is reported on every change, and it is the one text a "Save merged" saves.
 */
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { Compartment, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { separatorOf } from './file-edit-model.ts';
import { editorKit, languageFor } from './file-editor-kit.ts';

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

/**
 * The per-block buttons of the phone's merge, worded as the rest of the screen is. In `unifiedMergeView` the library's "accept" keeps the
 * person's lines as they are and its "reject" puts the file's lines back, so: accept = Keep mine, reject = Use theirs.
 */
const blockButton = (type: 'accept' | 'reject', action: (event: MouseEvent) => void): HTMLElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.name = type;
  button.textContent = type === 'accept' ? 'Keep mine' : 'Use theirs';
  button.onmousedown = action;
  return button;
};

const PHONE = '(max-width: 767px)';

const onPhone = (): boolean => typeof matchMedia === 'function' && matchMedia(PHONE).matches;

/** Whether the screen is a phone's, following a rotation or a resize. */
const usePhone = (): boolean => {
  const [phone, setPhone] = useState(onPhone);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia(PHONE);
    const change = (): void => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
};

export default function FileMerge({ path, mine, theirs, merging, onMine }: FileMergeProps) {
  const host = useRef<HTMLDivElement>(null);
  const report = useRef(onMine);
  report.current = onMine;
  // The person's text as of now: a change of layout (a rotation) builds the view again from it, never from the first text.
  const latest = useRef(mine);
  const phone = usePhone();

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const file = path;
    const left = latest.current;
    const right = theirs;
    const edit = merging;
    const language = new Compartment();
    const mineKit = (label: string): Extension =>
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
      });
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
      return () => {
        live = false;
        view.destroy();
      };
    }
    const view = new MergeView({
      parent: element,
      a: { doc: left, extensions: [mineKit(`Your text of ${file}`), language.of([])] },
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
    return () => {
      live = false;
      view.destroy();
    };
  }, [phone, path, theirs, merging]);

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
