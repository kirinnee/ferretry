/**
 * THE PANEL THAT SHOWS A STORED FILE BESIDE THE CHAT (a press on a file chip, or on a row of "Files in this chat").
 *
 * It lives at the shell's frame (`shell.background`), draws nothing until a file is opened, and then stands on the page's side
 * (full width on a phone): a picture, a clip, a song, a PDF or a text file is loaded first, with its progress, and then shown;
 * every other kind is offered for Download and is never drawn or run (a page the person sent stays bytes). A file above 100 MB
 * asks before it is loaded. Nothing streams, and nothing is kept: closing the panel lets go of what was loaded.
 */

import type { BackgroundViewProps } from '@ferretry/app';
import { cn } from '@ferretry/app/ui';
import { Download, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { StoredFile } from '../../contract/index.ts';
import { attachmentErrorMessage, formatAttachmentSize } from '../composer/attachments.ts';
import { ASK_ABOVE_BYTES, readStoredFile } from './file-reader.ts';
import { closeFileViewer, fileViewerTarget, subscribeFileViewer } from './file-viewer-store.ts';
import { displayType, fileKindOf } from './stored-files.ts';

type Phase =
  | { readonly kind: 'ask' }
  | { readonly kind: 'loading'; readonly loaded: number }
  | { readonly kind: 'ready'; readonly url: string; readonly blob: Blob }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly sentence: string };

/** The texts shown whole are cut here; a bigger text file is offered for download instead. */
const TEXT_SHOWN_BYTES = 1024 * 1024;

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
  const [text, setText] = useState<string | undefined>(undefined);
  const kind = fileKindOf(file.mime);
  const asked = phase.kind !== 'ask';

  useEffect(() => {
    if (!asked) return;
    const stop = new AbortController();
    let url: string | undefined;
    void (async () => {
      try {
        const parts = await readStoredFile(client, ferret, file.id, file.size, {
          signal: stop.signal,
          progress: (loaded: number) => setPhase({ kind: 'loading', loaded }),
        });
        const blob = new Blob(parts as BlobPart[], { type: displayType(file.mime) });
        if (kind === 'text' && file.size <= TEXT_SHOWN_BYTES) setText(await blob.text());
        url = URL.createObjectURL(blob);
        if (!stop.signal.aborted) setPhase({ kind: 'ready', url, blob });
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
  }, [asked, client, ferret, file.id, file.mime, file.size, kind]);

  return (
    <aside
      aria-label={`File: ${file.filename}`}
      className={cn(
        'fixed inset-y-0 right-0 z-[60] flex w-full max-w-[520px] flex-col border-border-strong border-l bg-surface text-fg shadow-popover',
      )}
      data-file-viewer=""
    >
      <header className="flex min-h-[48px] items-center gap-2 border-border-soft border-b px-3">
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
            <p className="m-0">This file is {formatAttachmentSize(file.size)}. It is loaded first, then shown.</p>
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
          <p className="m-0 text-center text-err text-sm" role="alert">
            {phase.sentence}
          </p>
        ) : kind === 'image' ? (
          <img alt={file.filename} className="max-h-full max-w-full object-contain" src={phase.url} />
        ) : kind === 'video' ? (
          <video className="max-h-full max-w-full" controls src={phase.url}>
            <track kind="captions" />
          </video>
        ) : kind === 'audio' ? (
          <audio controls src={phase.url}>
            <track kind="captions" />
          </audio>
        ) : kind === 'pdf' ? (
          <iframe className="h-full w-full border-0" src={phase.url} title={file.filename} />
        ) : kind === 'text' && text !== undefined ? (
          <pre className="m-0 h-full w-full overflow-auto whitespace-pre-wrap break-words text-meta">{text}</pre>
        ) : (
          <a
            className="inline-flex min-h-[44px] items-center gap-2 rounded-control border border-border-strong bg-surface-2 px-4 font-medium text-sm"
            download={file.filename}
            href={phase.url}
          >
            <Download aria-hidden="true" size={16} /> Download
          </a>
        )}
      </div>
    </aside>
  );
}
