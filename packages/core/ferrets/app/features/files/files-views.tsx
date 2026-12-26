/**
 * The Files tab's rendered surfaces, ported from
 * `ui/src/components/FilesTab.tsx`.
 *
 * The directory is the front door. Opening a file immediately shows its useful
 * form: Markdown as prose, recognised code with the app's existing highlighter,
 * everything else as text. Raw bytes and the git diff are icon actions ON that
 * file, never modes the reader must pick before seeing it. Git status stays in
 * the listing as a compact dot plus line counts instead of a second ceremony.
 *
 * Everything here is phone-first and measured at 360px: one vertical scroller
 * per pane, 44px rows, and wide content (long paths, long diff lines, wide
 * tables) scrolls INSIDE its own container so the page itself never scrolls
 * sideways. The measurements live in `files.css`.
 */

import { CornerLeftUp, FileText, Folder, Link2Off, Lock, RefreshCw, X } from 'lucide-react';
import { useMemo, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Loading as LoadingMark, trustedHighlight } from '@ferretry/app/ui';
import {
  baseName,
  entryRefusal,
  formatBytes,
  inertMasks,
  isMarkdownPath,
  joinRel,
  parentRel,
  renderableDiffLines,
  sortFsEntries,
  statusChip,
  type ParsedDiff,
} from './files-model.ts';
import {
  changeDescription,
  fileRefusal,
  HIGHLIGHT_LIMIT,
  type FileLineSelection,
  type OpenFileTab,
} from './files-tab-model.ts';
import { highlightDiffRows } from './diff-syntax.ts';
import { RichFilePreview, richFileKind } from './rich-file-preview.tsx';
import type { FilesScope } from './scope.ts';
import { langFromPath, useHighlight, WorkProse } from './seams.tsx';
import type { FsChange, FsFile, FsListing } from './wire.ts';

export interface NoteProps {
  tone?: 'plain' | 'warn' | 'err';
  role?: 'status' | 'alert';
  children: ReactNode;
}

export const Note = ({ tone = 'plain', role, children }: NoteProps) => (
  <div className="kt-fs-note" data-tone={tone === 'plain' ? undefined : tone} role={role}>
    {children}
  </div>
);

/** One loader for a files surface: `page` when it is the whole surface, `bar` when it is one part of it. */
export const Loading = ({ what, kind }: { what: string; kind: 'page' | 'panel' | 'bar' }) => (
  <LoadingMark kind={kind} label={`Loading ${what}…`} />
);

/**
 * The whole surface, refused by the daemon's machine — said ONCE, with nothing to press.
 *
 * Three panels for one condition is how this looked before, and two of them disagreed with the third
 * about whether browsing worked. A condition that cannot change earns one statement, no Retry (a
 * control guaranteed to fail is a lie in the shape of a button), and the daemon's own precise wording
 * folded away for whoever needs to know WHICH mechanism is missing.
 */
export const Unavailable = ({ detail }: { detail: string | null }) => (
  <Note tone="warn" role="status">
    <span>Browsing this ferret’s files is not available on the computer running this daemon.</span>
    {detail && (
      <details className="kt-fs-why">
        <summary>Why</summary>
        <p className="kt-fs-why-body">{detail}</p>
      </details>
    )}
  </Note>
);

export interface FailedProps {
  what: string;
  error: string;
  onRetry: () => void;
}

export const Failed = ({ what, error, onRetry }: FailedProps) => (
  <Note tone="err" role="alert">
    <span>
      Could not load {what}: {error}
    </span>
    <button
      type="button"
      className="kt-btn kt-btn--sm kt-fs-retry"
      onClick={onRetry}
      aria-label={`Retry loading ${what}`}
    >
      <RefreshCw size={13} aria-hidden="true" />
      Retry
    </button>
  </Note>
);

/**
 * The condensed git marker. `role="img"` rather than a bare span: the dot and
 * the counts are a single glyph whose whole meaning is in its label, and a
 * `<span aria-label>` with no role is not addressable by anything.
 */
export const ChangeIndicator = ({ change }: { change: FsChange }) => {
  const chip = statusChip(change.status);
  const knownAdd = change.additions !== undefined;
  const knownDel = change.deletions !== undefined;
  const showAdd = (change.additions ?? 0) > 0 || (knownAdd && ['A', '?'].includes(chip.code));
  const showDel = (change.deletions ?? 0) > 0 || (knownDel && chip.code === 'D');
  const unknownAdd = !knownAdd && ['A', '?', 'C'].includes(chip.code);
  const unknownDel = !knownDel && chip.code === 'D';
  const label = changeDescription(change);

  return (
    <span className="kt-fs-change" role="img" aria-label={label} title={label}>
      <span className="kt-fs-change-dot" data-tone={chip.tone} aria-hidden="true" />
      {(showAdd || unknownAdd) && (
        <span className="kt-fs-change-count" data-kind="add" aria-hidden="true">
          +{showAdd ? change.additions : ''}
        </span>
      )}
      {(showDel || unknownDel) && (
        <span className="kt-fs-change-count" data-kind="del" aria-hidden="true">
          −{showDel ? change.deletions : ''}
        </span>
      )}
    </span>
  );
};

export interface BrowseListProps {
  listing: FsListing;
  dir: string;
  changes?: ReadonlyMap<string, FsChange>;
  onEnter: (path: string) => void;
  onOpenFile: (path: string) => void;
}

export const BrowseList = ({ listing, dir, changes, onEnter, onOpenFile }: BrowseListProps) => {
  const entries = useMemo(() => sortFsEntries(listing.entries), [listing]);

  return (
    <ul className="m-0 list-none p-0">
      {dir && (
        <li>
          <button
            type="button"
            className="kt-fs-row"
            onClick={() => onEnter(parentRel(dir))}
            aria-label={`Up to ${parentRel(dir) || 'the ferret’s root'}`}
          >
            <CornerLeftUp size={15} className="kt-fs-icon" aria-hidden="true" />
            <span className="kt-fs-name">
              <span className="kt-fs-strong">..</span>
            </span>
          </button>
        </li>
      )}
      {entries.map(entry => {
        const refusal = entryRefusal(entry);
        const path = joinRel(dir, entry.name);
        const isDir = entry.type === 'dir';
        const openable = !refusal;
        const change = openable && !isDir ? changes?.get(path) : undefined;
        const icon = entry.escapes ? (
          <Link2Off size={15} className="kt-fs-icon" aria-hidden="true" />
        ) : refusal ? (
          <Lock size={15} className="kt-fs-icon" aria-hidden="true" />
        ) : isDir ? (
          <Folder size={15} className="kt-fs-icon" aria-hidden="true" />
        ) : (
          <FileText size={15} className="kt-fs-icon" aria-hidden="true" />
        );
        const body = (
          <>
            {icon}
            <span className="kt-fs-name">
              <span className="kt-fs-name-line">
                <span className="kt-fs-strong">
                  {entry.name}
                  {isDir ? '/' : ''}
                </span>
                {change && <ChangeIndicator change={change} />}
              </span>
              {refusal && <span className="kt-fs-dim">{refusal}</span>}
              {!refusal && entry.ignored && <span className="kt-fs-dim">{IGNORED_NOTICE}</span>}
            </span>
            <span className="kt-fs-meta">{isDir ? '' : formatBytes(entry.size)}</span>
          </>
        );
        if (!openable)
          return (
            <li key={entry.name}>
              {/* Not a disabled button: a control that exists only to refuse is
                  a worse answer than a row that states the reason. */}
              <div className="kt-fs-row" data-inert="true">
                {body}
              </div>
            </li>
          );
        return (
          <li key={entry.name}>
            <button
              type="button"
              className="kt-fs-row"
              onClick={() => (isDir ? onEnter(path) : onOpenFile(path))}
              aria-label={
                isDir
                  ? `Open folder ${entry.name}`
                  : `Open file ${entry.name}${entry.size != null ? `, ${formatBytes(entry.size)}` : ''}${
                      change ? `, ${changeDescription(change)}` : ''
                    }`
              }
            >
              {body}
            </button>
          </li>
        );
      })}
      {listing.truncated && (
        <li>
          <div className="kt-fs-note" role="status">
            Listing truncated by the daemon — this directory has more entries than the viewer serves at once.
          </div>
        </li>
      )}
      {!entries.length && (
        <li>
          {/* Also at depth: a nested empty folder shows the `..` row, so without
              this the pane would look like a list that failed to load. */}
          <div className="kt-fs-note" role="status">
            This folder is empty.
          </div>
        </li>
      )}
    </ul>
  );
};

/** `lang` (a highlighter id) colours the code of each row by syntax; none leaves the text plain. */
export const DiffBody = ({ parsed, lang }: { parsed: ParsedDiff; lang?: string | undefined }) => {
  const lines = useMemo(() => renderableDiffLines(parsed), [parsed]);
  const highlight = useHighlight(lang);
  const markup = useMemo(() => highlightDiffRows(lines, lang, highlight), [lines, lang, highlight]);
  // Both number columns are as wide as the largest number any row carries (never narrower than four digits).
  const digits = lines.reduce(
    (most, line) => Math.max(most, String(Math.max(line.oldNo ?? 0, line.newNo ?? 0)).length),
    4,
  );
  return (
    <div className="kt-fs-code scroll-thin">
      <div className="kt-fs-diff" style={{ '--kt-fs-digits': digits } as CSSProperties}>
        {lines.map((line, at) => {
          const html = markup[at] ?? null;
          const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : '';
          const isRow = line.kind === 'add' || line.kind === 'del' || line.kind === 'ctx';
          return (
            <div
              // Old/new line numbers plus the kind address a diff row exactly; the
              // original keyed on array position, which reshuffles on a reload.
              key={`${line.kind}:${line.oldNo ?? ''}:${line.newNo ?? ''}:${line.text}`}
              className="kt-fs-diff-line"
              data-kind={line.kind}
            >
              {isRow && (
                <>
                  <span className="kt-fs-gutter" aria-hidden="true">
                    {line.oldNo ?? ''}
                  </span>
                  <span className="kt-fs-gutter" aria-hidden="true">
                    {line.newNo ?? ''}
                  </span>
                </>
              )}
              {isRow && <span className="kt-fs-sign">{sign}</span>}
              {html === null || line.text === '' ? (
                // An empty row always holds a space, so copying a diff keeps its blank lines (inside a string or comment too).
                <span className="kt-fs-diff-text">{line.text || ' '}</span>
              ) : (
                // The highlighter's own escaped markup, split per line (diff-syntax.ts); plain rows never reach here.
                // biome-ignore lint/security/noDangerouslySetInnerHtml: highlighter output only, through the trusted-types policy
                <span className="kt-fs-diff-text" dangerouslySetInnerHTML={{ __html: trustedHighlight(html) }} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export interface SourceLinesProps {
  content: string;
  html: string | null;
  lang?: string;
  selection: FileLineSelection;
  targetLineRef?: RefObject<HTMLSpanElement | null>;
}

/** The lines a file really has: a closing newline ends the last line, it does not start another. */
const displayedLines = (content: string): number => {
  const count = content.split('\n').length;
  return content.endsWith('\n') ? count - 1 : count;
};

/** "from\n…\nto" (one text node), or nothing for an empty range. */
const numberRun = (from: number, to: number): string => {
  const out: number[] = [];
  for (let n = from; n <= to; n++) out.push(n);
  return out.join('\n');
};

/**
 * Code with its line numbers: ONE gutter column beside ONE `<pre>`, not a row per line, so a 20,000-line file is two
 * text nodes and the page stays quick. The gutter is `aria-hidden` and `user-select: none`, so a selection or a copy
 * holds the code only. `mark` is the selected range (a code-reference landing), if any.
 */
const NumberedCode = ({
  lines,
  mark,
  children,
}: {
  lines: number;
  mark?: { from: number; to: number } | undefined;
  children: ReactNode;
}) => {
  const gutter = useMemo(() => {
    if (!mark) return numberRun(1, lines);
    return [numberRun(1, mark.from - 1), numberRun(mark.from, mark.to), numberRun(mark.to + 1, lines)];
  }, [lines, mark]);
  return (
    <div className="kt-fs-code scroll-thin">
      <div className="kt-fs-grid" style={{ '--kt-fs-digits': String(lines).length } as CSSProperties}>
        <div className="kt-fs-nums" aria-hidden="true">
          {typeof gutter === 'string' ? (
            gutter
          ) : (
            <>
              {gutter[0]}
              {gutter[0] ? '\n' : ''}
              <span className="kt-fs-nums-mark">{gutter[1]}</span>
              {gutter[2] ? '\n' : ''}
              {gutter[2]}
            </>
          )}
        </div>
        {children}
      </div>
    </div>
  );
};

/**
 * A programmatic code-reference landing is source-oriented even for Markdown: a
 * prose renderer cannot honestly map source line 42 to a DOM paragraph. The
 * compact location rail states what landed, and one band behind the code gives
 * the range a stable address and a persistent (not flashing) treatment.
 */
export const SourceLines = ({ content, html, lang, selection, targetLineRef }: SourceLinesProps) => {
  const lineCount = useMemo(() => content.split(/\r?\n/u).length, [content]);
  const requestedEnd = selection.endLine ?? selection.line;
  const valid = selection.line <= lineCount;
  const visibleEnd = valid ? Math.min(requestedEnd, lineCount) : selection.line;
  const location =
    selection.endLine === undefined
      ? `Line ${selection.line}${selection.column === undefined ? '' : `, column ${selection.column}`}`
      : `Lines ${selection.line}–${selection.endLine}`;
  const shown = displayedLines(content);
  const mark = valid ? { from: selection.line, to: Math.min(visibleEnd, shown) } : undefined;

  return (
    <>
      <div className="kt-fs-location" data-tone={valid ? undefined : 'warn'} role="status">
        {valid
          ? requestedEnd > lineCount
            ? `${location} requested; this file ends at line ${lineCount}. Highlighting through the final line.`
            : `${location} highlighted.`
          : `${location} does not exist; this file has ${lineCount.toLocaleString()} ${lineCount === 1 ? 'line' : 'lines'}.`}
      </div>
      <NumberedCode lines={shown} mark={mark}>
        {valid && (
          <span
            ref={targetLineRef}
            className="kt-fs-band"
            data-line={selection.line}
            data-lines={visibleEnd - selection.line + 1}
            data-highlighted="true"
            data-column={
              selection.endLine === undefined && selection.column !== undefined ? selection.column : undefined
            }
            aria-current="location"
            style={
              { '--kt-fs-first': selection.line, '--kt-fs-count': visibleEnd - selection.line + 1 } as CSSProperties
            }
          />
        )}
        <CodePre content={content} html={html} lang={lang} />
      </NumberedCode>
    </>
  );
};

/** The code itself: escaped text, or the highlighter's own escaped markup. */
const CodePre = ({ content, html, lang }: { content: string; html: string | null; lang: string | undefined }) =>
  html === null ? (
    // Escaped by React — raw HTML is inserted ONLY for highlighter output, which escapes its own input (the same rule
    // markdown.tsx follows).
    <pre className="kt-fs-pre">{content}</pre>
  ) : (
    <pre className="kt-fs-pre">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: highlighted output is the registry's own escaped markup; the plain branch above never forwards caller text */}
      <code className={`hljs language-${lang}`} dangerouslySetInnerHTML={{ __html: trustedHighlight(html) }} />
    </pre>
  );

export interface FileBodyProps {
  file: FsFile;
  path: string;
  raw?: boolean;
  selection?: FileLineSelection;
  targetLineRef?: RefObject<HTMLSpanElement | null>;
  /** Rich bytes are read by the half's own client and rendered from a local object URL. */
  preview?: {
    readonly scope: FilesScope;
    readonly revision: number;
  };
}

/** Said wherever masked bytes are shown: the daemon replaced a private value, so this is not the real file. */
const MASKED_NOTICE = 'private values masked — this is not the file';
/** Said above a Markdown file that Git ignores and the daemon showed anyway: it is not part of the repository, and it is read only. */
const IGNORED_NOTICE = 'Ignored by git';

export const FileBody = ({ file, path, raw = false, selection, targetLineRef, preview }: FileBodyProps) => {
  const refusal = fileRefusal(file);
  const content = file.content ?? '';
  const lang = langFromPath(path);
  const renderedMarkdown = isMarkdownPath(path) && selection === undefined;
  // The drawing a rewrite of THIS file keeps while it is read: another file, or this one once masked, starts fresh.
  const fileKey = `file:${path}${file.redacted ? ':masked' : ''}`;
  const richKind = richFileKind(path);
  // `file.binary || content` is what stops a rich preview from swallowing the
  // empty-file answer: a PDF legitimately arrives with no text, an actually
  // empty `.csv` is still an empty file and says so.
  const showRichPreview =
    !raw &&
    selection === undefined &&
    richKind !== null &&
    preview !== undefined &&
    (file.binary === true || !!content);
  const highlight = useHighlight(lang);
  const html = useMemo(
    () => (refusal || raw || renderedMarkdown ? null : highlight(content, lang)),
    [refusal, raw, renderedMarkdown, content, lang, highlight],
  );
  const highlightingOff = !raw && html === null && lang !== undefined && content.length > HIGHLIGHT_LIMIT;
  const maskedNote = file.redacted ? (
    <Note tone="warn" role="status">
      {MASKED_NOTICE}
    </Note>
  ) : null;
  // A Markdown file Git ignores, shown to read: said above the text, beside the masked note when both apply.
  const ignoredNote =
    file.ignored === true && file.content != null ? <Note role="status">{IGNORED_NOTICE}</Note> : null;
  const notes = (
    <>
      {ignoredNote}
      {maskedNote}
    </>
  );
  const highlightNote = highlightingOff ? (
    <div className="kt-fs-note" role="status">
      Syntax highlighting is off above {HIGHLIGHT_LIMIT.toLocaleString()} characters.
    </div>
  ) : null;

  // A binary response is deliberately content-free on the ordinary text route.
  // A recognised rich type is the one exception: its separately requested,
  // bounded bytes still pass the daemon's containment and secrets gates before
  // this component creates a local object URL. `tooLarge`, denied and ignored
  // remain hard refusals with no client-side escape hatch.
  if (refusal && !(file.binary && showRichPreview))
    return (
      <Note tone="warn" role="status">
        {refusal}
      </Note>
    );
  // BEFORE the empty-text answer: a recognised rich type is served from its own
  // bounded byte read, so a binary response with no `content` is not an empty
  // file — announcing it as one is how a PDF used to render as "This file is
  // empty." instead of as a document.
  if (showRichPreview && preview)
    return <RichFilePreview scope={preview.scope} path={path} revision={preview.revision} />;
  if (!content) return <Note role="status">This file is empty.</Note>;
  if (!raw && renderedMarkdown)
    return (
      <>
        {notes}
        <div className="kt-fs-md">
          <WorkProse text={file.redacted ? inertMasks(content) : content} docKey={fileKey} fileKey={fileKey} />
        </div>
      </>
    );
  if (selection)
    return (
      <>
        {notes}
        {highlightNote}
        <SourceLines content={content} html={html} lang={lang} selection={selection} targetLineRef={targetLineRef} />
      </>
    );
  return (
    <>
      {notes}
      {highlightNote}
      <NumberedCode lines={displayedLines(content)}>
        <CodePre content={content} html={html} lang={lang} />
      </NumberedCode>
    </>
  );
};

export interface OpenFileTabsProps {
  tabs: readonly OpenFileTab[];
  activePath: string | null;
  onActivate: (path: string) => void;
  onClose: (path: string) => void;
}

/**
 * `role="toolbar"`, not `role="group"`: a group on a div is rewritten by the
 * semantic-elements rule into a `<fieldset>`, which is for form controls and
 * would break this rail's flex layout. A toolbar is what a row of activation
 * and close controls actually is, and it supports the label directly.
 */
export const OpenFileTabs = ({ tabs, activePath, onActivate, onClose }: OpenFileTabsProps) => (
  <div className="kt-fs-tabs scroll-thin" role="toolbar" aria-label="Open files">
    {tabs.map(tab => {
      const active = tab.path === activePath;
      return (
        <span key={tab.path} className="kt-fs-tab" data-active={active || undefined}>
          <button
            type="button"
            className="kt-fs-tab-open"
            aria-pressed={active}
            aria-label={`Show ${tab.path}`}
            onClick={() => onActivate(tab.path)}
            title={tab.path}
          >
            <FileText size={14} aria-hidden="true" />
            <span>{baseName(tab.path)}</span>
          </button>
          <button
            type="button"
            className="kt-fs-tab-close"
            onClick={() => onClose(tab.path)}
            aria-label={`Close ${tab.path}`}
            title={`Close ${tab.path}`}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      );
    })}
  </div>
);
