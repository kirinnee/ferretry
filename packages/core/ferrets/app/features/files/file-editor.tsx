/**
 * THE EDITOR SCREEN'S TEXT AREA: CodeMirror 6, loaded only when a person presses Edit (`React.lazy` in
 * `file-edit-panel.tsx`), so the page's start bundle does not carry it.
 *
 * It holds no state of the draft: it starts from the text the registry holds, tells the registry every change, and asks it
 * to save. The registry lives beyond this component, so leaving the pane loses nothing.
 */
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import { separatorOf } from './file-edit-model.ts';
import { editorKit, languageFor } from './file-editor-kit.ts';

export interface FileEditorProps {
  readonly path: string;
  /** The text to start from, read ONCE when the editor mounts. */
  readonly initial: string;
  readonly onChange: (text: string) => void;
  readonly onSave: () => void;
  /** Move the cursor into the text when it mounts (never asked on touch, where it would raise the keyboard). */
  readonly autoFocus: boolean;
}

export default function FileEditor({ path, initial, onChange, onSave, autoFocus }: FileEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const change = useRef(onChange);
  const save = useRef(onSave);
  change.current = onChange;
  save.current = onSave;
  // The text and the path are read once: a changing prop must never replace what the person is typing.
  const first = useRef({ initial, path, autoFocus });

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const { initial: text, path: file, autoFocus: focus } = first.current;
    const language = new Compartment();
    const view = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: text,
        extensions: [
          editorKit({
            label: `Editing ${file}`,
            ...(separatorOf(text) === undefined ? {} : { joinWith: separatorOf(text) }),
            onChange: next => change.current(next),
            onSave: () => save.current(),
          }),
          language.of([]),
        ],
      }),
    });
    let live = true;
    void languageFor(file).then(extension => {
      if (live && extension !== null) view.dispatch({ effects: language.reconfigure(extension) });
    });
    if (focus) view.focus();
    // The keyboard opening shrinks the visible page: the cursor may now be behind it, so it is scrolled into view again (the shell's own
    // reveal leaves a document-sized editor alone, because the top of the document is not where the cursor is).
    const keepCursorVisible = (): void => {
      if (view.hasFocus)
        view.dispatch({
          effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest', yMargin: 24 }),
        });
    };
    window.visualViewport?.addEventListener('resize', keepCursorVisible);
    return () => {
      window.visualViewport?.removeEventListener('resize', keepCursorVisible);
      live = false;
      view.destroy();
    };
  }, []);

  return <div ref={host} className="kt-fs-editor" data-editing="" />;
}
