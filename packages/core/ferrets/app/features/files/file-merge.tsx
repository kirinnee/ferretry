/**
 * THE CONFLICT VIEW'S TEXT: the person's text and the file as it is now, side by side (stacked on a phone, in `files.css`),
 * with what differs marked. `@codemirror/merge` is loaded only when a conflict happens (`React.lazy` in `file-edit-panel.tsx`).
 *
 * Both sides are read-only until "Merge by hand": then the person's side is editable and every changed block can be pulled in
 * from the other side. The text on the left is reported on every change, and it is the one text a "Save merged" saves.
 */
import { MergeView } from '@codemirror/merge';
import { Compartment } from '@codemirror/state';
import { useEffect, useRef } from 'react';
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

export default function FileMerge({ path, mine, theirs, merging, onMine }: FileMergeProps) {
  const host = useRef<HTMLDivElement>(null);
  const report = useRef(onMine);
  report.current = onMine;
  const first = useRef({ path, mine, theirs, merging });

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const { path: file, mine: left, theirs: right, merging: edit } = first.current;
    const language = new Compartment();
    const view = new MergeView({
      parent: element,
      a: {
        doc: left,
        extensions: [
          editorKit({
            label: `Your text of ${file}`,
            ...(separatorOf(left) === undefined ? {} : { joinWith: separatorOf(left) }),
            readOnly: !edit,
            ...(edit ? { onChange: (text: string) => report.current(text) } : {}),
          }),
          language.of([]),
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
    let live = true;
    void languageFor(file).then(extension => {
      if (!live || extension === null) return;
      view.a.dispatch({ effects: language.reconfigure(extension) });
      view.b.dispatch({ effects: language.reconfigure(extension) });
    });
    return () => {
      live = false;
      view.destroy();
    };
  }, []);

  return <div ref={host} className="kt-fs-merge kt-fs-code" data-merging={merging || undefined} />;
}
