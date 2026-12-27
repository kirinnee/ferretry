/**
 * "FILES IN THIS CHAT": the list behind the + menu's line of that name. Every file the person has sent to this ferret, newest
 * first, with a small icon, its name and its size; a press puts `%attachment:<id>/<name>` into the words (Conversation's own
 * Add to chat, so the token reaches only THIS ferret's composer), which then draws as a chip with the file's name. The box
 * on top finds a file by part of its name. A file that is no longer on this computer is listed and says so.
 */

import { cn, useDialogFocus } from '@ferretry/app/ui';
import { Eye, File as FileIcon, FileText, Film, Image as ImageIcon, Music, type LucideIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StoredFile } from '../../contract/index.ts';
import { addToChatFor } from '../composer/add-to-chat.ts';
import { formatAttachmentSize } from '../composer/attachments.ts';
import type { DaemonConnection } from '../composer/seam.ts';
import { useOptionalConversationClient } from '../client.ts';
import { openFileViewer } from './file-viewer-store.ts';
import { type FileKind, fileKindOf, fileToken, listStoredFiles } from './stored-files.ts';

const ICONS: Readonly<Record<FileKind, LucideIcon>> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  pdf: FileText,
  text: FileText,
  other: FileIcon,
};

/** The files whose name holds every word typed, in the order given. An empty box keeps them all. */
export const matchingFiles = (files: readonly StoredFile[], typed: string): readonly StoredFile[] => {
  const words = typed.toLowerCase().split(/\s+/u).filter(Boolean);
  return words.length === 0
    ? files
    : files.filter(file => words.every(word => file.filename.toLowerCase().includes(word)));
};

interface FilesInChatProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly daemon: DaemonConnection;
  readonly ferretId: string;
}

export function FilesInChat({ open, onClose, daemon, ferretId }: FilesInChatProps) {
  const client = useOptionalConversationClient();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [files, setFiles] = useState<readonly StoredFile[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const dialogFocus = useDialogFocus(open, dialogRef, onClose, { autoFocus: false });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) dialog.showModal?.();
    return () => {
      if (dialog.open) dialog.close?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || client === null) return;
    const stop = new AbortController();
    setFiles(undefined);
    setFailed(false);
    setTyped('');
    setNote('');
    listStoredFiles(client, ferretId, stop.signal).then(
      list => {
        if (!stop.signal.aborted) setFiles(list);
      },
      () => {
        if (!stop.signal.aborted) setFailed(true);
      },
    );
    return () => stop.abort();
  }, [open, client, ferretId]);

  const add = useCallback(
    (file: StoredFile) => {
      const token = fileToken(file);
      if (token === null) {
        setNote('That file’s name cannot be written as a reference, so it was not added.');
        return;
      }
      addToChatFor(daemon.daemonId).add(ferretId, token);
      onClose();
    },
    [daemon.daemonId, ferretId, onClose],
  );

  if (!open) return null;
  const shown = files === undefined ? [] : matchingFiles(files, typed);
  return (
    <dialog
      aria-label="Files in this chat"
      aria-modal="true"
      className="fixed inset-0 m-0 h-dvh max-h-none w-dvw max-w-none overflow-hidden border-0 bg-transparent p-0 text-fg backdrop:bg-scrim"
      data-testid="chat-files"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={dialogFocus.onKeyDown}
      ref={dialogRef}
      tabIndex={-1}
    >
      <div className="absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-panel border border-x-0 border-b-0 border-border-strong bg-surface pb-[max(0.5rem,var(--inset-bottom))] shadow-popover sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[420px] sm:rounded-panel sm:border-x sm:border-b">
        <p className="px-4 pt-3 pb-1 font-medium text-faint text-meta uppercase tracking-wide">Files in this chat</p>
        <div className="px-3 pb-2">
          <input
            aria-label="Find a file by part of its name"
            autoFocus
            className="min-h-[44px] w-full rounded-control border border-border-soft bg-surface-2 px-3 text-sm"
            onChange={event => setTyped(event.target.value)}
            placeholder="Find a file by part of its name"
            type="search"
            value={typed}
          />
        </div>
        <ul aria-label="Files" className="m-0 flex min-h-0 flex-1 list-none flex-col overflow-y-auto p-1">
          {files === undefined && !failed ? <Line>Looking…</Line> : null}
          {failed ? <Line>The files could not be read from this computer. Try again in a moment.</Line> : null}
          {files !== undefined && files.length === 0 ? <Line>No file has been sent in this chat yet.</Line> : null}
          {files !== undefined && files.length > 0 && shown.length === 0 ? (
            <Line>No file has that in its name.</Line>
          ) : null}
          {shown.map(file => (
            <FileRow
              file={file}
              key={file.id}
              onAdd={() => add(file)}
              onOpen={() => {
                openFileViewer({ daemon: daemon.daemonId, ferret: ferretId, file });
                onClose();
              }}
            />
          ))}
        </ul>
        {note === '' ? null : (
          <p className="m-0 px-4 py-1 text-faint text-meta" role="status">
            {note}
          </p>
        )}
        <div className="px-3 pt-1">
          <button
            className="flex min-h-[48px] w-full items-center justify-center rounded-control border border-border-soft bg-surface-2 font-medium text-sm hover:bg-surface"
            onClick={onClose}
            type="button"
          >
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}

const Line = ({ children }: { readonly children: ReactNode }) => (
  <li className="px-3 py-3 text-muted text-sm">{children}</li>
);

function FileRow({
  file,
  onAdd,
  onOpen,
}: {
  readonly file: StoredFile;
  readonly onAdd: () => void;
  readonly onOpen: () => void;
}) {
  const Icon = ICONS[fileKindOf(file.mime)];
  return (
    <li className="flex items-center gap-1">
      <button
        className={cn(
          'flex min-h-[56px] min-w-0 flex-1 items-center gap-3 rounded-control px-2 text-left hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          file.present ? 'text-fg' : 'text-muted',
        )}
        onClick={onAdd}
        type="button"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-border-soft bg-surface-2 text-muted">
          <Icon aria-hidden="true" size={20} />
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate font-medium text-sm" title={file.filename}>
            {file.filename}
          </span>
          <span className="block text-meta text-muted">
            {file.present ? formatAttachmentSize(file.size) : 'This file is not on this computer'}
          </span>
        </span>
      </button>
      {file.present ? (
        <button
          aria-label={`Open ${file.filename}`}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
          onClick={onOpen}
          title="Open beside the chat"
          type="button"
        >
          <Eye aria-hidden="true" size={16} />
        </button>
      ) : null}
    </li>
  );
}

/** The "Files in this chat" line of the + menu and the list it opens, for this composer's ferret. */
export function useChatFiles(daemon: DaemonConnection, ferretId: string): { open: () => void; sheet: ReactNode } {
  const [shown, setShown] = useState(false);
  const close = useCallback(() => setShown(false), []);
  return {
    open: () => setShown(true),
    sheet: <FilesInChat daemon={daemon} ferretId={ferretId} onClose={close} open={shown} />,
  };
}
