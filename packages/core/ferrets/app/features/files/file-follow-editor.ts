/**
 * WHAT THE EDITOR DOES WITH A CHANGE FROM DISK: the CodeMirror half of following (`file-follow-merge.ts` is the pure half).
 *
 * The change goes in as ONE transaction that is not in the undo history, so the person's undo takes back only their own typing;
 * the cursor, the selection and the scroll are mapped by CodeMirror itself (nothing here moves them); and the lines the disk
 * changed carry a mark for a few seconds. Nothing here saves anything.
 */
import { type Extension, StateEffect, StateField, Transaction, type TransactionSpec } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { LineRange, Splice } from './file-follow-merge.ts';

/** How long the marked lines stay marked. */
export const MARK_MS = 4000;

const markLines = StateEffect.define<readonly LineRange[]>();
const clearMarks = StateEffect.define<null>();

const lineMark = Decoration.line({ class: 'kt-fs-followed' });

const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(clearMarks)) next = Decoration.none;
      else if (effect.is(markLines))
        next = Decoration.set(
          effect.value.flatMap(range =>
            Array.from({ length: range.to - range.from + 1 }, (_, at) =>
              lineMark.range(transaction.state.doc.line(range.from + at).from),
            ),
          ),
        );
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field),
});

const markTheme = EditorView.baseTheme({
  '.kt-fs-followed': { backgroundColor: 'var(--accent-soft)' },
});

/** The field that draws the marks and the colour it draws them in: part of every editing surface. */
export const followMarks: Extension = [marks, markTheme];

/** The transaction that puts a change from disk into the text a person is typing in: one step, not in the undo history. */
export const followSpec = (splices: readonly Splice[], lines: readonly LineRange[]): TransactionSpec => ({
  changes: [...splices],
  ...(lines.length === 0 ? {} : { effects: markLines.of(lines) }),
  annotations: Transaction.addToHistory.of(false),
});

/** The transaction that takes the marks off. */
export const unmarkSpec = (): TransactionSpec => ({ effects: clearMarks.of(null) });
