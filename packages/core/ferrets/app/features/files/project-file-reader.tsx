/**
 * ONE FILE OF A PROJECT'S FOLDER, drawn with Ferrets' own viewer (`ferrets.file-reader`, the hook Ferrets provides to Projects).
 *
 * It reads through the route Projects owns (`GET /v1/projects/:id/files/content`: a person's masked read, behind the file list's
 * own privacy rules) and draws the answer with the same `FileBody` a ferret's file view uses, so a project file looks and
 * behaves like a ferret's. It is read only and knows nothing of a ferret: no edit, no version, no "open in a ferret". The one-row
 * head holds what the caller leads with (a back arrow), the path, Copy as an icon and one slot the caller fills (Projects' "Ask a ferret").
 * Text is marked by selecting it; lines named in the address (`?lines=`) are marked too.
 */
import { Check, Copy } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FerretsFileAbout,
  FerretsFileReader,
  FerretsFileReaderProps,
  FerretsFileReaderSelection,
  FerretsTextReader,
} from '../../../contract/index.ts';
import { callFailure, type FerretsClient } from '../../lib/client.ts';
import { FsFileSchema, type FsFile } from './wire.ts';
import { FileQuote } from './file-quote.tsx';
import { Failed, FileBody, Loading, Note } from './files-views.tsx';
// The line numbers' column, the code's font and the sideways scroll live in this file; a page where no ferret file was ever opened has not loaded it.
import './files.css';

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

/** The lines of `content` named by `selection` (1-based, inclusive). */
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

function ProjectFileReaderView({
  client,
  signs,
  projectId,
  path,
  selection,
  lead,
  renderAsk,
}: FerretsFileReaderProps & { readonly client: FerretsClient; readonly signs: FerretsTextReader | undefined }) {
  const { read, retry } = useProjectFile(client, projectId, path);
  const [copied, setCopied] = useState(false);
  const file = read.state === 'ready' ? read.file : undefined;
  const content = file?.content;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // The last text selected inside the body: a press on Copy or Ask (a phone clears the selection on touch) must not lose what was marked.
  const heldRef = useRef('');
  useEffect(() => {
    const keep = () => {
      const picked = selectedIn(bodyRef.current);
      if (picked !== '') heldRef.current = picked;
    };
    const drop = (event: Event) => {
      if (event.target instanceof Node && bodyRef.current?.contains(event.target) === true) heldRef.current = '';
    };
    document.addEventListener('selectionchange', keep);
    document.addEventListener('pointerdown', drop);
    return () => {
      document.removeEventListener('selectionchange', keep);
      document.removeEventListener('pointerdown', drop);
    };
  }, []);

  const about = useCallback((): FerretsFileAbout => {
    const picked = selectedIn(bodyRef.current) || heldRef.current;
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

  const body =
    file === undefined ? null : (
      <FileBody file={file} path={path} {...(selection === undefined ? {} : { selection })} />
    );
  const ask = useMemo(() => (renderAsk === undefined ? null : (renderAsk(about) as ReactNode)), [renderAsk, about]);

  return (
    <div className="grid min-w-0 max-w-full gap-xs" data-file-reader={path}>
      <div className="flex min-w-0 items-center gap-xs" data-file-reader-head="">
        {lead as ReactNode}
        {/* The path is cut at its FRONT (the file's own name is the part to read); the whole path is on a press and as the title. */}
        <span
          className="mono min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-ui text-fg"
          style={{ direction: 'rtl', textAlign: 'left' }}
          title={path}
          data-file-reader-path=""
        >
          <bdi>{path}</bdi>
        </span>
        {file !== undefined && content !== undefined && (
          <button
            type="button"
            className="kt-btn kt-btn--sm shrink-0"
            onClick={copy}
            onMouseDown={event => event.preventDefault()}
            aria-label={copied ? 'Copied' : 'Copy the selected or marked text, or the file'}
            title="Copy"
          >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>
        )}
        {ask}
      </div>
      {read.state === 'loading' && <Loading what="the file" kind="panel" />}
      {read.state === 'refused' && (
        <Note tone="warn" role="status">
          {read.words}
        </Note>
      )}
      {read.state === 'failed' && <Failed what="the file" error={read.error} onRetry={retry} />}
      {file !== undefined && (
        <div ref={bodyRef} className="min-w-0 max-w-full overflow-x-auto" data-file-reader-body="">
          <FileQuote path={path}>
            {signs === undefined ? body : (signs.render({ children: body }) as ReactNode)}
          </FileQuote>
        </div>
      )}
    </div>
  );
}

/** The hook's value for one daemon's client. `signs` proves the signs in a drawn document; a project's file is no ferret's, so only what belongs to the machine. */
export const createFileReader = (client: FerretsClient, signs?: FerretsTextReader): FerretsFileReader => ({
  render: props => <ProjectFileReaderView client={client} signs={signs} {...props} />,
});
