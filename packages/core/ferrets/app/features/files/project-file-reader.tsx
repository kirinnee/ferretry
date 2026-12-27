/**
 * ONE FILE OF A PROJECT'S FOLDER, drawn with Ferrets' own viewer (`ferrets.file-reader`, the hook Ferrets provides to Projects).
 *
 * It reads through the route Projects owns (`GET /v1/projects/:id/files/content`: a person's masked read, behind the file list's
 * own privacy rules) and draws the answer with the same `FileBody` a ferret's file view uses, so a project file looks and
 * behaves like a ferret's. It is read only and knows nothing of a ferret: no edit, no version, no "open in a ferret". The bar
 * marks lines (the caller keeps them in the address), copies, and carries one slot the caller fills (Projects' "Ask a ferret").
 */
import { Check, Copy } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FerretsFileAbout,
  FerretsFileReader,
  FerretsFileReaderProps,
  FerretsFileReaderSelection,
} from '../../../contract/index.ts';
import { callFailure, type FerretsClient } from '../../lib/client.ts';
import { FsFileSchema, type FsFile } from './wire.ts';
import { Failed, FileBody, Loading, Note } from './files-views.tsx';

const CONTENT = 'GET /v1/projects/:id/files/content';

/** Said when a file or a folder is private: the words the person reads, never a code. */
export const PRIVATE_FILE_WORDS = 'This file holds keys or a sign-in, so it is not shown here.';
export const PRIVATE_FOLDER_WORDS = 'This folder is private, so its files are not shown here.';
export const NO_READER_WORDS = 'Files cannot be opened here: this machine has no file reader.';

type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly file: FsFile }
  | { readonly state: 'refused'; readonly words: string }
  | { readonly state: 'failed'; readonly error: string };

/** What a refusal of the route says in words; `undefined` for a failure that is not one of the three the page knows. */
const refusalWords = (failure: unknown): string | undefined => {
  const code = callFailure(failure)?.code;
  if (code === 'project_file_private') return PRIVATE_FILE_WORDS;
  if (code === 'project_folder_private') return PRIVATE_FOLDER_WORDS;
  if (code === 'file_reader_unavailable') return NO_READER_WORDS;
  return undefined;
};

const failureWords = (failure: unknown): string => {
  const message = callFailure(failure)?.message;
  return typeof message === 'string' && message !== '' ? message : 'the machine did not answer';
};

/** The lines of `content` from `from` to `to` (1-based, inclusive). */
/**
 * The text the person selected INSIDE the file's own body, or '' — a selection anywhere else on the page (the menu, the path, another
 * paragraph) is not about this file and is never taken as its quote: it falls back to the marked lines.
 */
export const selectedIn = (body: HTMLElement | null): string => {
  const picked = globalThis.getSelection?.();
  if (body === null || picked === undefined || picked === null || picked.rangeCount === 0) return '';
  const { anchorNode, focusNode } = picked;
  if (anchorNode === null || focusNode === null || !body.contains(anchorNode) || !body.contains(focusNode)) return '';
  return picked.toString().trim();
};

const linesOf = (content: string, selection: FerretsFileReaderSelection): string =>
  content
    .split(/\r?\n/u)
    .slice(selection.line - 1, selection.endLine ?? selection.line)
    .join('\n');

const useProjectFile = (client: FerretsClient, projectId: string, path: string) => {
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setRead({ state: 'loading' });
    // `attempt` re-reads on Retry; the dependency list names it.
    void attempt;
    client
      .call<unknown>(CONTENT, { params: { id: projectId }, query: { path } })
      .then(answer => {
        if (!current) return;
        const parsed = FsFileSchema.safeParse(answer);
        setRead(
          parsed.success
            ? { state: 'ready', file: parsed.data }
            : { state: 'failed', error: 'the machine answered with something this page cannot read' },
        );
      })
      .catch((failure: unknown) => {
        if (!current) return;
        const words = refusalWords(failure);
        setRead(words === undefined ? { state: 'failed', error: failureWords(failure) } : { state: 'refused', words });
      });
    return () => {
      current = false;
    };
  }, [client, projectId, path, attempt]);
  return { read, retry: () => setAttempt(count => count + 1) };
};

const number = (text: string): number | undefined => {
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 ? value : undefined;
};

/** From / To fields that mark lines, and a button that clears the mark. */
function MarkLines({
  selection,
  onSelect,
}: {
  readonly selection: FerretsFileReaderSelection | undefined;
  readonly onSelect: (selection: FerretsFileReaderSelection | undefined) => void;
}) {
  const [from, setFrom] = useState(selection === undefined ? '' : String(selection.line));
  const [to, setTo] = useState(selection?.endLine === undefined ? '' : String(selection.endLine));
  useEffect(() => {
    setFrom(selection === undefined ? '' : String(selection.line));
    setTo(selection?.endLine === undefined ? '' : String(selection.endLine));
  }, [selection]);
  const start = number(from);
  const end = to === '' ? undefined : number(to);
  const valid = start !== undefined && (to === '' || (end !== undefined && end >= start));
  return (
    <form
      className="flex flex-wrap items-center gap-xs text-meta text-muted"
      data-file-reader-mark=""
      onSubmit={event => {
        event.preventDefault();
        if (valid && start !== undefined) onSelect(end === undefined ? { line: start } : { line: start, endLine: end });
      }}
    >
      <label className="flex items-center gap-1">
        Lines from
        <input
          className="kt-input"
          style={{ width: '4.5rem' }}
          inputMode="numeric"
          value={from}
          onChange={event => setFrom(event.target.value)}
          aria-label="Mark lines from"
        />
      </label>
      <label className="flex items-center gap-1">
        to
        <input
          className="kt-input"
          style={{ width: '4.5rem' }}
          inputMode="numeric"
          value={to}
          onChange={event => setTo(event.target.value)}
          aria-label="Mark lines to"
        />
      </label>
      <button type="submit" className="kt-btn kt-btn--sm" disabled={!valid}>
        Mark
      </button>
      {selection !== undefined && (
        <button type="button" className="kt-btn kt-btn--sm" onClick={() => onSelect(undefined)}>
          Clear mark
        </button>
      )}
    </form>
  );
}

function ProjectFileReaderView({
  client,
  projectId,
  path,
  selection,
  onSelect,
  renderAsk,
}: FerretsFileReaderProps & { readonly client: FerretsClient }) {
  const { read, retry } = useProjectFile(client, projectId, path);
  const [copied, setCopied] = useState(false);
  const file = read.state === 'ready' ? read.file : undefined;
  const content = file?.content;
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const about = useCallback((): FerretsFileAbout => {
    const picked = selectedIn(bodyRef.current);
    const marked = selection !== undefined && content !== undefined ? linesOf(content, selection) : '';
    const text = picked !== '' ? picked : marked;
    return { path, text, ...(selection === undefined ? {} : { selection }) };
  }, [path, selection, content]);

  const copy = useCallback(() => {
    const { text } = about();
    const words = text !== '' ? text : (content ?? '');
    if (words === '') return;
    void globalThis.navigator?.clipboard?.writeText(words).then(() => setCopied(true));
  }, [about, content]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const ask = useMemo(() => (renderAsk === undefined ? null : (renderAsk(about) as ReactNode)), [renderAsk, about]);

  return (
    <div className="grid min-w-0 max-w-full gap-xs" data-file-reader={path}>
      <div className="flex flex-wrap items-center justify-between gap-xs">
        <span className="mono min-w-0 break-all text-ui text-fg" data-file-reader-path="">
          {path}
        </span>
        <span className="flex flex-wrap items-center gap-xs">
          {file !== undefined && content !== undefined && (
            <button
              type="button"
              className="kt-btn kt-btn--sm"
              onClick={copy}
              aria-label="Copy the marked or selected text, or the file"
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {ask}
        </span>
      </div>
      {file !== undefined && content !== undefined && <MarkLines selection={selection} onSelect={onSelect} />}
      {read.state === 'loading' && <Loading what="the file" kind="panel" />}
      {read.state === 'refused' && (
        <Note tone="warn" role="status">
          {read.words}
        </Note>
      )}
      {read.state === 'failed' && <Failed what="the file" error={read.error} onRetry={retry} />}
      {file !== undefined && (
        <div ref={bodyRef} className="min-w-0 max-w-full overflow-x-auto" data-file-reader-body="">
          <FileBody file={file} path={path} {...(selection === undefined ? {} : { selection })} />
        </div>
      )}
    </div>
  );
}

/** The hook's value for one daemon's client. */
export const createFileReader = (client: FerretsClient): FerretsFileReader => ({
  render: props => <ProjectFileReaderView client={client} {...props} />,
});
