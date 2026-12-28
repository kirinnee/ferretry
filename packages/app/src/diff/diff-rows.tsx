import { memo, type ReactNode, useMemo } from 'react';
import { useHighlight } from '../prose/highlight.ts';
import { trustedHighlight } from '../security/trusted-types.ts';
import { colourOf, type HunkColour, hunkColour } from './block-colour.ts';
import { type DiffHunk, type DiffLine, type DiffSide, type SplitRow, splitRows } from './diff-hunks.ts';
import { hasControls, VisibleText } from './visible-text.tsx';

/** Where a line sits, for a thread drawn under it: its file, the side it is on and its number on that side. */
export interface LineAt {
  readonly path: string;
  readonly side: DiffSide;
  readonly line: number;
}
/** Draws something under a line (review threads). Returns nothing for a line that has none. */
export type LineExtras = (at: LineAt) => ReactNode;

const MARK = { add: '+', del: '−', context: ' ' } as const;
/** The class of a row's tint, its number and its sign (`styles/diff.css`). */
const TONE = { add: 'fy-diff-row--add', del: 'fy-diff-row--del', context: 'fy-diff-row--context' } as const;

/**
 * One line's text. A language the app's highlighter knows is coloured by it; anything else is the plain
 * escaped text. A line that is part of a hunk is coloured WITH the lines around it (`block`, see `block-colour.ts`) so a
 * comment or a string over several lines is right on each; a line that holds hidden controls, or was cut, is coloured on
 * its own, run by run, so its controls are still drawn as chips. The highlighter's own contract is what makes the markup safe (it escapes what it tokenizes), the same one
 * the transcript's code blocks rely on; a stranger's text is never forwarded as markup on either path.
 */
const Run = memo(function Run({ text, lang }: { readonly text: string; readonly lang: string | undefined }) {
  const highlight = useHighlight(lang);
  const html = useMemo(() => highlight(text, lang), [text, lang, highlight]);
  if (html === null) return <>{text}</>;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: the highlighter's own escaped markup (see above)
  return <span dangerouslySetInnerHTML={{ __html: trustedHighlight(html) }} />;
});

/**
 * One line's text with its bidi and zero-width controls drawn as visible chips first (the highlighter only ever sees the
 * runs between them), and a note when the parser kept only the start of a very long line.
 */
const Code = memo(function Code({
  text,
  lang,
  cut,
  block,
}: {
  readonly text: string;
  readonly lang: string | undefined;
  readonly cut: number | undefined;
  readonly block?: string | undefined;
}) {
  // An empty line holds a space, so a copy of the diff keeps it (inside a string or a comment too).
  if (text === '' && cut === undefined) return <> </>;
  const whole = block !== undefined && cut === undefined && !hasControls(text);
  return (
    <>
      {whole ? (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: the highlighter's own escaped markup, cut back into lines
        <span dangerouslySetInnerHTML={{ __html: trustedHighlight(block) }} />
      ) : (
        <VisibleText render={run => <Run lang={lang} text={run} />} text={text} />
      )}
      {cut === undefined ? null : (
        <span className="pl-1 text-meta text-faint" data-diff-cut={cut}>
          … {cut.toLocaleString('en-US')} more characters not shown
        </span>
      )}
    </>
  );
});

/** Every place a line sits at: a context line is on both sides (a thread can be on either), a change on the one it is on. */
const placesOf = (path: string, line: DiffLine): readonly LineAt[] => [
  ...(line.newLine === undefined ? [] : [{ path, side: 'right', line: line.newLine } as const]),
  ...(line.oldLine === undefined ? [] : [{ path, side: 'left', line: line.oldLine } as const]),
];

function Extras({ at, extras }: { readonly at: LineAt; readonly extras: LineExtras | undefined }) {
  const node = extras === undefined ? null : extras(at);
  return node === null || node === undefined || node === false ? null : <div className="col-span-full">{node}</div>;
}

const Gutter = ({ n }: { readonly n: number | undefined }) => (
  <span aria-hidden="true" className="fy-diff-num" data-gutter={n ?? ''}>
    {n ?? ''}
  </span>
);

const Sign = ({ kind }: { readonly kind: DiffLine['kind'] }) => (
  <span aria-hidden="true" className="fy-diff-sign">
    {MARK[kind]}
  </span>
);

/** What an element that draws a line says about it: a quote, a comment and a link to a line all read these. */
const said = (path: string, line: DiffLine, side: DiffSide) => ({
  'data-diff-line': line.kind,
  'data-diff-now': line.newLine,
  'data-diff-number': side === 'left' ? line.oldLine : line.newLine,
  'data-diff-path': path,
  'data-diff-side': side,
  'data-diff-was': line.oldLine,
});

/** A line's words: its colour, its hidden letters, and what stands after it. `data-diff-text` holds the file's own text and nothing else. */
function Words({
  line,
  lang,
  colour,
  side,
}: {
  readonly line: DiffLine;
  readonly lang: string | undefined;
  readonly colour: HunkColour;
  readonly side: DiffSide | 'unified';
}) {
  return (
    <>
      <span data-diff-text="">
        <Code block={colourOf(colour, line, side)} cut={line.cut} lang={lang} text={line.text} />
      </span>
      {line.noNewline === true ? <span className="pl-2 text-meta text-faint">no newline at end of file</span> : null}
    </>
  );
}

/** The colour of a hunk: the one its file keeps for it, or its own where it is drawn alone. */
function useHunkColour(given: HunkColour | undefined, hunk: DiffHunk, lang: string | undefined): HunkColour {
  const highlight = useHighlight(lang);
  const own = useMemo(
    () => (given === undefined ? hunkColour(hunk, lang, highlight) : undefined),
    [given, hunk, lang, highlight],
  );
  return given ?? (own as HunkColour);
}

function HunkHeader({ hunk }: { readonly hunk: DiffHunk }) {
  return (
    <div className="fy-diff-hunk col-span-full text-meta" data-diff-hunk={hunk.header}>
      <VisibleText text={hunk.header} />
    </div>
  );
}

export interface HunkProps {
  readonly hunk: DiffHunk;
  readonly path: string;
  readonly lang: string | undefined;
  readonly extras?: LineExtras | undefined;
  /** The colour its file keeps for it, so a longer window of it never recolours the lines already drawn. */
  readonly colour?: HunkColour | undefined;
}

/** The one-column view: removed and added lines stacked, with both line numbers. */
export function UnifiedHunk({ hunk, path, lang, extras, colour: given }: HunkProps) {
  const colour = useHunkColour(given, hunk, lang);
  return (
    <div className="grid grid-cols-[var(--fy-diff-num)_var(--fy-diff-num)_minmax(0,1fr)]" data-diff-view="unified">
      <HunkHeader hunk={hunk} />
      {hunk.lines.map((line, index) => {
        const places = placesOf(path, line);
        return (
          <div
            className={`col-span-full grid grid-cols-subgrid ${TONE[line.kind]}`}
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a hunk never reorder
            key={index}
            {...said(path, line, places[0]?.side ?? 'right')}
          >
            <Gutter n={line.oldLine} />
            <Gutter n={line.newLine} />
            <span className="min-w-0 whitespace-pre-wrap break-words px-2">
              <Sign kind={line.kind} />
              <Words colour={colour} lang={lang} line={line} side="unified" />
            </span>
            {places.map(place => (
              <Extras at={place} extras={extras} key={place.side} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Half({
  line,
  side,
  path,
  lang,
  colour,
}: {
  readonly line: DiffLine | undefined;
  readonly side: DiffSide;
  readonly path: string;
  readonly lang: string | undefined;
  readonly colour: HunkColour;
}) {
  if (line === undefined)
    return (
      <>
        <span aria-hidden="true" className="fy-diff-row--none" />
        <span aria-hidden="true" className="fy-diff-row--none" />
      </>
    );
  // A context line is the same on both sides; only a changed line takes its colour on its own side.
  const tone = TONE[line.kind];
  return (
    <>
      <span className={`grid ${tone}`}>
        <Gutter n={side === 'left' ? line.oldLine : line.newLine} />
      </span>
      <span className={`min-w-0 whitespace-pre-wrap break-words px-2 ${tone}`} {...said(path, line, side)}>
        <Words colour={colour} lang={lang} line={line} side={side} />
      </span>
    </>
  );
}

/** The two-column view: the old file on the left, the new on the right, changed lines side by side. */
export function SplitHunk({ hunk, path, lang, extras, colour: given }: HunkProps) {
  const rows = useMemo(() => splitRows(hunk), [hunk]);
  const colour = useHunkColour(given, hunk, lang);
  return (
    <div
      className="grid grid-cols-[var(--fy-diff-num)_minmax(0,1fr)_var(--fy-diff-num)_minmax(0,1fr)]"
      data-diff-view="split"
    >
      <HunkHeader hunk={hunk} />
      {rows.map((row, index) => {
        const left = row.left;
        const right = row.right;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are derived from the hunk and never reorder
          <div className="col-span-full grid grid-cols-subgrid" key={index}>
            <Half colour={colour} line={left} lang={lang} path={path} side="left" />
            <Half colour={colour} line={right} lang={lang} path={path} side="right" />
            {left?.oldLine === undefined ? null : (
              <Extras at={{ path, side: 'left', line: left.oldLine }} extras={extras} />
            )}
            {right?.newLine === undefined ? null : (
              <Extras at={{ path, side: 'right', line: right.newLine }} extras={extras} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A column of numbers beside lines that run on: it stands still while they move. */
function Numbers({ lines, side }: { readonly lines: readonly (DiffLine | undefined)[]; readonly side: DiffSide }) {
  return (
    <div aria-hidden="true">
      {lines.map((line, index) => (
        <div
          className={`fy-diff-one fy-diff-num ${line === undefined ? 'fy-diff-row--none' : TONE[line.kind]}`}
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a hunk never reorder
          key={index}
        >
          {(side === 'left' ? line?.oldLine : line?.newLine) ?? ''}
        </div>
      ))}
    </div>
  );
}

/** Lines that run on, in one box that moves sideways (`DiffLines` moves the others of the file with it). */
function Pane({
  lines,
  side,
  path,
  lang,
  colour,
}: {
  readonly lines: readonly (DiffLine | undefined)[];
  readonly side: DiffSide | 'unified';
  readonly path: string;
  readonly lang: string | undefined;
  readonly colour: HunkColour;
}) {
  return (
    <div className="fy-diff-pane" data-diff-pane={side}>
      <div className="fy-diff-long">
        {lines.map((line, index) =>
          line === undefined ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a hunk never reorder
            <div aria-hidden="true" className="fy-diff-one fy-diff-row--none" key={index} />
          ) : (
            <div
              className={`fy-diff-one px-2 ${TONE[line.kind]}`}
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a hunk never reorder
              key={index}
              {...said(path, line, side === 'unified' ? (line.newLine === undefined ? 'left' : 'right') : side)}
            >
              {side === 'unified' ? <Sign kind={line.kind} /> : null}
              <Words colour={colour} lang={lang} line={line} side={side} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/** What stands under one row, both sides of it; nothing for a row that has none. */
const underRow = (row: SplitRow, path: string, extras: LineExtras | undefined): readonly ReactNode[] => {
  if (extras === undefined) return [];
  const places = [
    ...(row.right?.newLine === undefined ? [] : [{ path, side: 'right', line: row.right.newLine } as const]),
    ...(row.left?.oldLine === undefined ? [] : [{ path, side: 'left', line: row.left.oldLine } as const]),
  ];
  return places.map(extras).filter(node => node !== null && node !== undefined && node !== false);
};

/**
 * A hunk whose long lines run on, in one column or two. The rows between two threads are one part: its numbers stand still beside boxes that
 * move sideways, and a thread stands under its line over the whole width, never carried away with the text.
 */
export function LongHunk({ hunk, path, lang, extras, colour: given, split }: HunkProps & { readonly split: boolean }) {
  const colour = useHunkColour(given, hunk, lang);
  const rows = useMemo(
    (): readonly SplitRow[] =>
      split
        ? splitRows(hunk)
        : hunk.lines.map(line => ({
            ...(line.kind === 'add' ? {} : { left: line }),
            ...(line.kind === 'del' ? {} : { right: line }),
          })),
    [hunk, split],
  );
  const parts: ReactNode[] = [];
  let from = 0;
  rows.forEach((row, index) => {
    const under = underRow(row, path, extras);
    if (under.length === 0 && index < rows.length - 1) return;
    const run = rows.slice(from, index + 1);
    from = index + 1;
    const left = run.map(each => each.left);
    const right = run.map(each => each.right);
    parts.push(
      split ? (
        <div
          className="grid grid-cols-[var(--fy-diff-num)_minmax(0,1fr)_var(--fy-diff-num)_minmax(0,1fr)]"
          key={`rows-${String(index)}`}
        >
          <Numbers lines={left} side="left" />
          <Pane colour={colour} lang={lang} lines={left} path={path} side="left" />
          <Numbers lines={right} side="right" />
          <Pane colour={colour} lang={lang} lines={right} path={path} side="right" />
        </div>
      ) : (
        <div
          className="grid grid-cols-[var(--fy-diff-num)_var(--fy-diff-num)_minmax(0,1fr)]"
          key={`rows-${String(index)}`}
        >
          <Numbers lines={run.map(each => each.left ?? each.right)} side="left" />
          <Numbers lines={run.map(each => each.right ?? each.left)} side="right" />
          <Pane
            colour={colour}
            lang={lang}
            lines={run.map(each => each.right ?? each.left)}
            path={path}
            side="unified"
          />
        </div>
      ),
      ...under.map((node, at) => <div key={`under-${String(index)}-${String(at)}`}>{node}</div>),
    );
  });
  return (
    <div data-diff-view={split ? 'split' : 'unified'}>
      <HunkHeader hunk={hunk} />
      {parts}
    </div>
  );
}
