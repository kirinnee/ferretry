import { Button } from '@ferretry/app/ui';
import { type ReactNode, useCallback } from 'react';
import { useMaybeCompose } from './context.tsx';
import type { DiffRange } from './quote.ts';
import { SelectionScope } from './selection-scope.tsx';

const elementOf = (node: Node | null): Element | null =>
  node instanceof Element ? node : (node?.parentElement ?? null);

/** The closest ancestor matching `selector` that is INSIDE `root` (an element outside the region never counts). */
const within = (root: HTMLElement, node: Node | null, selector: string): HTMLElement | undefined => {
  const found = elementOf(node)?.closest<HTMLElement>(selector);
  return found !== null && found !== undefined && root.contains(found) ? found : undefined;
};

/**
 * Text the person selected in GitHub's words (a description, a comment, a review): both ends of the selection must be
 * inside such a text, so a heading or a button is never quoted by accident.
 */
const readProse = (root: HTMLElement, selection: Selection): { readonly text: string } | undefined => {
  const range = selection.getRangeAt(0);
  if (!within(root, range.startContainer, '[data-gh-text]') || !within(root, range.endContainer, '[data-gh-text]'))
    return undefined;
  const text = selection.toString();
  return text.trim() === '' ? undefined : { text };
};

/**
 * **Send to ferret**: starts a message to a ferret with the selection quoted. The selection itself is copied before the
 * toolbar lets it go, so the composer can keep the quoted text marked while it is open.
 */
function SendToFerretButton({
  send,
  text,
  range,
  done,
}: {
  readonly send: (selected: string, range?: DiffRange, kept?: Range) => void;
  readonly text: string;
  readonly range?: DiffRange | undefined;
  readonly done: () => void;
}) {
  return (
    <Button
      data-selection-send-to-ferret=""
      onClick={() => {
        const selection = window.getSelection();
        const kept = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : undefined;
        send(text, range, kept);
        done();
      }}
      size="sm"
      type="button"
    >
      Send to ferret
    </Button>
  );
}

/** Wraps the conversation: a selection in its texts offers **Quote**. Without a PR page around it, it is only a wrapper. */
export function QuoteScope({ children }: { readonly children: ReactNode }) {
  const compose = useMaybeCompose();
  const quote = compose?.quote;
  const sendToFerret = compose?.sendToFerret;
  const actions = useCallback(
    (found: { readonly text: string }, done: () => void) => (
      <>
        <Button
          onClick={() => {
            quote?.(found.text);
            done();
          }}
          size="sm"
          type="button"
        >
          Quote
        </Button>
        {sendToFerret !== undefined && <SendToFerretButton done={done} send={sendToFerret} text={found.text} />}
      </>
    ),
    [quote, sendToFerret],
  );
  if (compose === undefined) return <>{children}</>;
  return (
    <SelectionScope actions={actions} name="prose" read={readProse}>
      {children}
    </SelectionScope>
  );
}

interface DiffFound {
  readonly text: string;
  /** Set when the selection is lines of one file on one side: only then can it be commented on. */
  readonly range: DiffRange | undefined;
  /** Where the words are, for a quote: also when they go over a removed line and the new one, or on into the next file. */
  readonly place: DiffRange | undefined;
}

interface RowAt {
  readonly path: string;
  readonly side: 'left' | 'right';
  readonly number: number;
  /** Its line in the new file; a removed line has none. */
  readonly now: number | undefined;
  /** Its line in the old file; an added line has none. */
  readonly was: number | undefined;
}

const numbered = (value: string | undefined): number | undefined => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};

const lineOf = (element: HTMLElement | undefined): RowAt | undefined => {
  const number = numbered(element?.dataset.diffNumber);
  const side = element?.dataset.diffSide;
  const path = element?.dataset.diffPath;
  if (number === undefined || path === undefined || (side !== 'left' && side !== 'right')) return undefined;
  return { path, side, number, now: numbered(element?.dataset.diffNow), was: numbered(element?.dataset.diffWas) };
};

/**
 * The marks without the ends that cover no words: three clicks on a line end at the start of the NEXT one (in Chrome behind its sign), a drag may begin behind the last
 * letter of the line above. Numbers and signs beside the words are no words either.
 */
const wordsOf = (marked: Range): Range => {
  const range = marked.cloneRange();
  const { startContainer: start, endContainer: end } = marked;
  if (start === end) return range;
  const beside = (node: Node): Element | null => elementOf(node)?.closest('[aria-hidden="true"]') ?? null;
  const words = document.createTreeWalker(marked.commonAncestorContainer, NodeFilter.SHOW_TEXT, node =>
    beside(node) === null ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  );
  // What stands right behind the marks: the numbers or the sign they end in, a text they end before the first letter of, or a part of a line.
  const behind = beside(end) ?? end.childNodes[marked.endOffset] ?? (marked.endOffset === 0 ? end : undefined);
  if (behind !== undefined) {
    words.currentNode = behind;
    const last = words.previousNode();
    if (last !== null) range.setEnd(last, (last.textContent ?? '').length);
  }
  if (start.nodeType === Node.TEXT_NODE && marked.startOffset === (start.textContent ?? '').length) {
    words.currentNode = start;
    const first = words.nextNode();
    if (first !== null && !range.collapsed && range.comparePoint(first, 0) === 0) range.setStart(first, 0);
  }
  return range;
};

/**
 * The lines a quote names. A mark over a change begins on a removed line and ends on a new one, and one column shows them under each other: with a
 * new line in it the quote names the NEW file's lines, the ones a reader finds there. With removed lines and none new it names the old side's, and
 * with neither the new side's. On into another file: the first one's.
 */
function placeOfRows(rows: readonly RowAt[], path: string): DiffRange | undefined {
  const own = rows.filter(row => row.path === path);
  const old = own.some(row => row.now === undefined) && !own.some(row => row.side === 'right' && row.was === undefined);
  const lines = own.flatMap(row => (old ? row.was : row.now) ?? []);
  if (lines.length === 0) return undefined;
  return {
    path,
    side: old ? 'left' : 'right',
    startLine: lines.reduce((least, line) => Math.min(least, line)),
    line: lines.reduce((most, line) => Math.max(most, line)),
  };
}

/** What a quote of a review comment says about the lines the comment is on: the words are the comment, not those lines. */
const ABOUT_THREAD = '(a review comment on these lines)';

/**
 * Words marked inside ONE review comment (under a diff line or in the list of outdated threads): the text, and the lines of
 * the thread it is on, when the thread has them, for the quote's sign. Both ends must be in the same comment's text, so a
 * button, a name or a time beside it is never quoted by accident.
 */
const readThread = (root: HTMLElement, selection: Selection): DiffFound | undefined => {
  const marked = selection.getRangeAt(0);
  const start = within(root, marked.startContainer, '[data-thread-text]');
  if (start === undefined || start !== within(root, marked.endContainer, '[data-thread-text]')) return undefined;
  const text = selection.toString();
  if (text.trim() === '') return undefined;
  const card = start.closest<HTMLElement>('[data-thread]');
  const path = card?.dataset.threadPath;
  const line = numbered(card?.dataset.threadLine);
  const first = numbered(card?.dataset.threadStart);
  if (path === undefined || line === undefined) return { text, range: undefined, place: undefined };
  const place: DiffRange = {
    path,
    side: card?.dataset.side === 'left' ? 'left' : 'right',
    startLine: first !== undefined && first < line ? first : line,
    line,
    about: ABOUT_THREAD,
  };
  return { text, range: undefined, place };
};

/** Diff lines the person selected: the text, and the lines when both ends are on the same file and side. */
const readDiff = (root: HTMLElement, selection: Selection): DiffFound | undefined => {
  const thread = readThread(root, selection);
  if (thread !== undefined) return thread;
  const range = wordsOf(selection.getRangeAt(0));
  const start = within(root, range.startContainer, '[data-diff-line]');
  const end = within(root, range.endContainer, '[data-diff-line]');
  if (start === undefined || end === undefined) return undefined;
  // A thread or a reply box drawn under a line is not the line.
  if (
    within(root, range.startContainer, '[data-compose-extras]') ||
    within(root, range.endContainer, '[data-compose-extras]')
  )
    return undefined;
  const text = selection.toString();
  if (text.trim() === '') return undefined;
  const first = lineOf(start);
  const last = lineOf(end);
  if (first === undefined || last === undefined) return { text, range: undefined, place: undefined };
  if (first.path === last.path && first.side === last.side) {
    const same: DiffRange = {
      path: first.path,
      side: first.side,
      startLine: Math.min(first.number, last.number),
      line: Math.max(first.number, last.number),
    };
    // An unchanged line marked on the old half is a line of the new file too, and that is where a reader looks for it.
    const moved = first.side === 'left' && first.now !== undefined && last.now !== undefined;
    return {
      text,
      range: same,
      place: moved
        ? { ...same, side: 'right', startLine: Math.min(first.now, last.now), line: Math.max(first.now, last.now) }
        : same,
    };
  }
  const rows = [...root.querySelectorAll<HTMLElement>('[data-diff-line]')].filter(row => range.intersectsNode(row));
  return {
    text,
    range: undefined,
    place: placeOfRows(
      rows.flatMap(row => lineOf(row) ?? []),
      first.path,
    ),
  };
};

/** What a selection of diff lines or of a review comment offers: **Quote**, **Send to ferret**, and **Comment on these lines** when they can be. */
function useDiffActions(): (found: DiffFound, done: () => void) => ReactNode {
  const compose = useMaybeCompose();
  return useCallback(
    (found: DiffFound, done: () => void) => (
      <>
        <Button
          onClick={() => {
            compose?.quote(found.text, found.place);
            done();
          }}
          size="sm"
          type="button"
        >
          Quote
        </Button>
        {compose?.sendToFerret !== undefined && (
          <SendToFerretButton done={done} range={found.place} send={compose.sendToFerret} text={found.text} />
        )}
        {found.range !== undefined && (
          <Button
            onClick={() => {
              const range = found.range;
              if (range !== undefined && compose?.commentOnLines(range) === true) done();
            }}
            size="sm"
            type="button"
          >
            Comment on these lines
          </Button>
        )}
      </>
    ),
    [compose],
  );
}

/** Wraps the Files tab: a selection of diff lines or of a review comment under them offers **Quote**, and **Comment on these lines** when they can be. */
export function DiffSelectionScope({ children }: { readonly children: ReactNode }) {
  const compose = useMaybeCompose();
  const actions = useDiffActions();
  if (compose === undefined) return <>{children}</>;
  return (
    <SelectionScope actions={actions} name="diff" read={readDiff}>
      {children}
    </SelectionScope>
  );
}

/** Wraps the list of threads that are not on a diff line: a selection inside one comment offers the same **Quote**. */
export function ThreadSelectionScope({ children }: { readonly children: ReactNode }) {
  const compose = useMaybeCompose();
  const actions = useDiffActions();
  if (compose === undefined) return <>{children}</>;
  return (
    <SelectionScope actions={actions} name="thread" read={readThread}>
      {children}
    </SelectionScope>
  );
}
