/**
 * THE EDITOR'S PARTS, shared by the editor and the conflict view: both load only on demand (`file-editor.tsx`,
 * `file-merge.tsx`), so nothing here is in the page's start bundle.
 *
 * The colours are the app's own `--syn-*` ramp (the reading view's highlighter paints from the same ramp), and the geometry is
 * the reading view's (`files.css`: `.kt-fs-code`, `.kt-fs-grid`): the same font, size, whole-pixel line height, gutter and
 * padding, so pressing Edit does not move a line of text. The language grammars are separate chunks, fetched for the file's
 * own extension only.
 *
 * Nothing here evaluates text or builds HTML: CodeMirror writes through DOM properties and its own `<style>` element (the
 * app's policy allows inline style, and `require-trusted-types-for 'script'` guards only the HTML/script sinks it never uses).
 */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { type Extension, EditorState } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { lineEndings } from './file-edit-model.ts';

/** Syntax colours: one role to one `--syn-*` token, the same roles the reading view's highlighter draws. */
const palette = HighlightStyle.define([
  { tag: [tags.comment, tags.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  {
    tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword, tags.tagName],
    color: 'var(--syn-keyword)',
  },
  { tag: [tags.string, tags.regexp, tags.special(tags.string), tags.character], color: 'var(--syn-string)' },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.function(tags.variableName)),
    ],
    color: 'var(--syn-function)',
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syn-type)' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.constant(tags.variableName)], color: 'var(--syn-number)' },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--syn-property)' },
  { tag: [tags.meta, tags.processingInstruction, tags.annotation], color: 'var(--syn-meta)' },
  { tag: [tags.punctuation, tags.operator, tags.bracket, tags.separator], color: 'var(--syn-punct)' },
  { tag: [tags.heading], color: 'var(--syn-function)', fontWeight: 'bold' },
  { tag: [tags.link, tags.url], color: 'var(--syn-keyword)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.inserted, color: 'var(--syn-addition)' },
  { tag: tags.deleted, color: 'var(--syn-deletion)' },
]);

/**
 * The reading view's frame, in the editor's own classes. `--kt-code-*` and `--kt-fs-digits` come from the `.kt-fs-code`
 * wrapper, so the phone's smaller padding follows with no second copy of it.
 */
const frame = EditorView.theme({
  '&': { color: 'var(--code-fg)', backgroundColor: 'var(--code-bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--code-font-size)',
    lineHeight: 'var(--kt-code-leading)',
  },
  '.cm-content': {
    padding: 'var(--kt-code-pad-y) var(--kt-code-pad-end) var(--kt-code-pad-y) 0',
    caretColor: 'var(--code-fg)',
  },
  '.cm-line': { padding: '0' },
  '.cm-gutters': { backgroundColor: 'var(--code-bg)', color: 'var(--syn-comment)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': {
    boxSizing: 'content-box',
    minWidth: '2ch',
    padding: '0 var(--kt-code-num-gap) 0 var(--kt-code-pad-start)',
    textAlign: 'end',
  },
  '.cm-gutter': { paddingBlock: 'var(--kt-code-pad-y)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--code-sel-bg)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--code-fg)' },
  '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--fg)', borderColor: 'var(--border)' },
  '.cm-searchMatch': { backgroundColor: 'var(--warn-bg)' },
  '.cm-searchMatch-selected': { backgroundColor: 'var(--accent-soft)' },
});

export interface KitOptions {
  /** Called when the document changes (the whole new text). Absent: a read-only pane. */
  readonly onChange?: (text: string) => void;
  /** Cmd/Ctrl+S. */
  readonly onSave?: () => void;
  /** What a screen reader calls the editing surface. */
  readonly label: string;
  readonly readOnly?: boolean;
  /** The text's own line separator, when it is not \n: CodeMirror joins its lines with it, so a CRLF file stays CRLF on Save. */
  readonly lineSeparator?: string;
}

/** The extensions of one editing surface. */
export const editorKit = ({ onChange, onSave, label, readOnly = false, lineSeparator }: KitOptions): Extension[] => [
  ...(lineSeparator === undefined ? [] : [EditorState.lineSeparator.of(lineSeparator)]),
  lineNumbers(),
  history(),
  drawSelection(),
  search({ top: true }),
  highlightSelectionMatches(),
  syntaxHighlighting(palette),
  frame,
  EditorState.tabSize.of(2),
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  // A phone's keyboard must not "fix" code: no autocorrect, no capital letters, no red squiggles.
  EditorView.contentAttributes.of({
    autocorrect: 'off',
    autocapitalize: 'off',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': label,
    'aria-multiline': 'true',
  }),
  keymap.of([
    ...(onSave === undefined
      ? []
      : [
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              onSave();
              return true;
            },
          },
        ]),
    ...defaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
  ]),
  ...(onChange === undefined
    ? []
    : [
        EditorView.updateListener.of(update => {
          // sliceDoc joins the lines with the text's own separator; doc.toString() would always write \n.
          if (update.docChanged) onChange(update.state.sliceDoc());
        }),
      ]),
];

/** The separator an editor is told for a text: CRLF only when every break is CRLF (a mixed text is never offered for editing). */
export const separatorOf = (text: string): string | undefined => (lineEndings(text) === 'crlf' ? '\r\n' : undefined);

const extension = (path: string): string =>
  path
    .slice(path.lastIndexOf('/') + 1)
    .split('.')
    .slice(1)
    .pop()
    ?.toLowerCase() ?? '';

/** The grammar for a file, fetched on its own, or `null` for a file with none (plain text still edits). */
export const languageFor = async (path: string): Promise<Extension | null> => {
  switch (extension(path)) {
    case 'ts':
    case 'mts':
    case 'cts':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true });
    case 'tsx':
      return (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true });
    case 'js':
    case 'mjs':
    case 'cjs':
      return (await import('@codemirror/lang-javascript')).javascript();
    case 'jsx':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'json':
    case 'jsonc':
      return (await import('@codemirror/lang-json')).json();
    case 'yaml':
    case 'yml':
      return (await import('@codemirror/lang-yaml')).yaml();
    case 'md':
    case 'mdx':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'html':
    case 'htm':
      return (await import('@codemirror/lang-html')).html();
    case 'py':
      return (await import('@codemirror/lang-python')).python();
    case 'rs':
      return (await import('@codemirror/lang-rust')).rust();
    case 'go':
      return (await import('@codemirror/lang-go')).go();
    default:
      return null;
  }
};
