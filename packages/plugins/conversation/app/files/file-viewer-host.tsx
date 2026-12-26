/**
 * THE PANEL THAT SHOWS A STORED FILE BESIDE THE CHAT (a press on a file chip, or on a row of "Files in this chat").
 *
 * It lives at the shell's frame (`shell.background`), draws nothing until a file is opened, and then stands on the page's side
 * (full width on a phone): a picture, a clip, a song or a text file is loaded first, with its progress, and then shown. A PDF
 * is not drawn in a frame (the app's own policy has no `blob:` frame source, and a phone shows one page of a frame): it is
 * offered to open in a new tab, and to download. Every other kind is offered for Download and is never drawn or run (a page the
 * person sent stays bytes); a small one that is plainly text is shown as text, which cannot run. A file above 100 MB asks before
 * it is loaded. Nothing streams, and nothing is kept: closing the panel lets go of what was loaded.
 *
 * A break of the connection asks for the same piece again, a few times; then the panel says why and offers Try again, which
 * goes on from what is already loaded. The loaded pieces are Blobs, so the browser may keep them on its disk.
 */

import { type BackgroundViewProps, useOptionalRouter } from '@ferretry/app';
import { cn, ExternalLink as ExternalAnchor, useBackDismiss } from '@ferretry/app/ui';
import { Download, ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { StoredFile } from '../../contract/index.ts';
import { attachmentErrorMessage, formatAttachmentSize } from '../composer/attachments.ts';
import { ASK_ABOVE_BYTES, readStoredFile } from './file-reader.ts';
import { closeFileViewer, fileViewerTarget, subscribeFileViewer } from './file-viewer-store.ts';
import { displayType, fileKindOf } from './stored-files.ts';

type Phase =
  | { readonly kind: 'ask' }
  | { readonly kind: 'loading'; readonly loaded: number }
  | { readonly kind: 'ready'; readonly url: string; readonly text: string | undefined }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly sentence: string };

/** The texts shown whole are cut here; a bigger text file is offered for download instead. */
export const TEXT_SHOWN_BYTES = 1024 * 1024;

/** The bytes as text when they are valid UTF-8 with no zero byte; otherwise `undefined` (a file of bytes is not text). */
export async function plainText(blob: Blob): Promise<string | undefined> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function FileViewerHost({ daemon, client }: BackgroundViewProps) {
  const target = useSyncExternalStore(subscribeFileViewer, fileViewerTarget, fileViewerTarget);
  if (target === undefined || target.daemon !== daemon) return null;
  return createPortal(
    <FilePanel client={client} ferret={target.ferret} file={target.file} key={`${target.ferret}/${target.file.id}`} />,
    document.body,
  );
}

function FilePanel({
  client,
  ferret,
  file,
}: {
  readonly client: BackgroundViewProps['client'];
  readonly ferret: string;
  readonly file: StoredFile;
}) {
  const [phase, setPhase] = useState<Phase>(
    file.size > ASK_ABOVE_BYTES ? { kind: 'ask' } : { kind: 'loading', loaded: 0 },
  );
  const [attempt, setAttempt] = useState(0);
  // The browser may not play what it was given (an iPhone's HEVC, a codec it does not have): a black box would say nothing.
  const [unplayable, setUnplayable] = useState(false);
  const loaded = useRef<Blob[]>([]);
  const panel = useRef<HTMLElement | null>(null);
  const kind = fileKindOf(file.mime);
  const asked = phase.kind !== 'ask';
  const shown = kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text';

  useBackDismiss(true, closeFileViewer);

  // The focus goes to the panel when it opens and back to what was pressed (the chip) when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, []);

  // Going to another page (another ferret) closes it.
  const router = useOptionalRouter();
  const entry = router?.entryKey;
  const opened = useRef(entry);
  useEffect(() => {
    if (entry !== opened.current) closeFileViewer();
  }, [entry]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the Try again trigger
  useEffect(() => {
    if (!asked) return;
    const stop = new AbortController();
    let url: string | undefined;
    setPhase({ kind: 'loading', loaded: loaded.current.reduce((sum, part) => sum + part.size, 0) });
    void (async () => {
      try {
        const parts = await readStoredFile(client, ferret, file.id, file.size, {
          parts: loaded.current,
          signal: stop.signal,
          progress: (have: number) => setPhase({ kind: 'loading', loaded: have }),
        });
        const blob = new Blob([...parts], { type: displayType(file.mime) });
        // A small file that is text, or an unknown kind that plainly is, is shown as text; that cannot run.
        const text =
          file.size <= TEXT_SHOWN_BYTES && (kind === 'text' || kind === 'other') ? await plainText(blob) : undefined;
        // The panel may have been closed while the text was read: no address is made for a panel that is gone.
        if (stop.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPhase({ kind: 'ready', url, text });
      } catch (error) {
        if (stop.signal.aborted) return;
        const status = (error as { status?: unknown }).status;
        setPhase(status === 404 ? { kind: 'gone' } : { kind: 'failed', sentence: attachmentErrorMessage(error) });
      }
    })();
    return () => {
      stop.abort();
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [asked, attempt, client, ferret, file.id, file.mime, file.size, kind]);

  return (
    <aside
      aria-label={`File: ${file.filename}`}
      className={cn(
        'fixed inset-y-0 right-0 z-[60] flex w-full max-w-[520px] flex-col border-border-strong border-l bg-surface pb-[env(safe-area-inset-bottom)] text-fg shadow-popover focus:outline-none',
      )}
      data-file-viewer=""
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          closeFileViewer();
        }
      }}
      ref={panel}
      tabIndex={-1}
    >
      <header className="flex min-h-[48px] items-center gap-2 border-border-soft border-b px-3 pt-[env(safe-area-inset-top)]">
        <span className="min-w-0 flex-1 truncate font-medium text-sm" title={file.filename}>
          {file.filename}
        </span>
        <span className="shrink-0 text-faint text-meta">{formatAttachmentSize(file.size)}</span>
        {phase.kind === 'ready' ? (
          <a
            aria-label={`Download ${file.filename}`}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
            download={file.filename}
            href={phase.url}
            title="Download"
          >
            <Download aria-hidden="true" size={16} />
          </a>
        ) : null}
        <button
          aria-label="Close the file"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
          onClick={closeFileViewer}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
        {phase.kind === 'ask' ? (
          <div className="flex flex-col items-center gap-2 text-center text-sm">
            <p className="m-0">
              This file is {formatAttachmentSize(file.size)}. It is loaded first,{' '}
              {shown ? 'then shown.' : 'then you can save it.'}
            </p>
            <button
              className="min-h-[44px] rounded-control border border-border-strong bg-surface-2 px-4 font-medium"
              onClick={() => setPhase({ kind: 'loading', loaded: 0 })}
              type="button"
            >
              Load it
            </button>
          </div>
        ) : phase.kind === 'loading' ? (
          <div className="flex w-full flex-col gap-2 text-center text-meta text-muted" role="status">
            <progress className="w-full" max={file.size} value={phase.loaded} />
            <span>
              {formatAttachmentSize(phase.loaded)} of {formatAttachmentSize(file.size)}
            </span>
          </div>
        ) : phase.kind === 'gone' ? (
          <p className="m-0 text-center text-sm">This file is not on this computer any more.</p>
        ) : phase.kind === 'failed' ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <p className="m-0 text-err text-sm" role="alert">
              {phase.sentence}
            </p>
            <button
              className="min-h-[44px] rounded-control border border-border-strong bg-surface-2 px-4 font-medium text-sm"
              onClick={() => setAttempt(count => count + 1)}
              type="button"
            >
              Try again
            </button>
          </div>
        ) : unplayable && phase.text === undefined ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <p className="m-0 text-sm" role="alert">
              This browser cannot show this file.
            </p>
            <a
              className="inline-flex min-h-[44px] items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-4 font-medium text-sm"
              download={file.filename}
              href={phase.url}
            >
              <Download aria-hidden="true" size={16} /> Download
            </a>
          </div>
        ) : phase.text !== undefined ? (
          <pre className="m-0 h-full w-full overflow-auto whitespace-pre-wrap break-words text-meta">{phase.text}</pre>
        ) : kind === 'image' ? (
          <img
            alt={file.filename}
            className="max-h-full max-w-full object-contain"
            onError={() => setUnplayable(true)}
            src={phase.url}
          />
        ) : kind === 'video' ? (
          <video className="max-h-full max-w-full" controls onError={() => setUnplayable(true)} src={phase.url}>
            <track kind="captions" />
          </video>
        ) : kind === 'audio' ? (
          <audio controls onError={() => setUnplayable(true)} src={phase.url}>
            <track kind="captions" />
          </audio>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {kind === 'pdf' ? (
              <ExternalAnchor
                className="inline-flex min-h-[44px] items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-4 font-medium text-sm"
                href={phase.url}
              >
                <ExternalLink aria-hidden="true" size={16} /> Open in a new tab
              </ExternalAnchor>
            ) : null}
            <a
              className="inline-flex min-h-[44px] items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-4 font-medium text-sm"
              download={file.filename}
              href={phase.url}
            >
              <Download aria-hidden="true" size={16} /> Download
            </a>
          </div>
        )}
      </div>
    </aside>
  );
}
