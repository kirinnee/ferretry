/**
 * THE CARD UNDER A MESSAGE FOR A LARGE FILE (above 32 MiB): its name, its kind and size, and Open, which shows it beside the
 * chat. It loads NOTHING by itself: the old one-request route does not have the file, and a clip is not fetched until a person
 * asks. A file that is not on this computer (a moved ferret) says so.
 */

import { cn } from '@ferretry/app/ui';
import { FileIcon, FileText, Film, ImageIcon, type LucideIcon, Music } from 'lucide-react';
import type { StoredFile } from '../../contract/index.ts';
import { AttachmentPlusButton, AttachmentPlusNote, useAttachmentPlus } from '../composer/attachment-plus.tsx';
import { attachmentTypeLabel, formatAttachmentSize, type StoredTranscriptAttachment } from '../composer/attachments.ts';
import type { DaemonConnection } from '../composer/seam.ts';
import { openFileViewer } from './file-viewer-store.ts';
import { type FileKind, fileKindOf } from './stored-files.ts';

const ICONS: Readonly<Record<FileKind, LucideIcon>> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  pdf: FileText,
  text: FileText,
  other: FileIcon,
};

export function LargeFileCard({
  daemon,
  attachment,
  file,
}: {
  readonly daemon: DaemonConnection;
  readonly attachment: StoredTranscriptAttachment;
  readonly file: StoredFile;
}) {
  const plus = useAttachmentPlus({ daemon, attachment });
  const Icon = ICONS[fileKindOf(file.mime)];
  return (
    <div
      className="flex min-w-0 max-w-full gap-2 rounded-control border border-border-soft bg-surface-2 p-2 text-left"
      data-large-file={file.id}
    >
      <Icon aria-hidden="true" className="mt-0.5 shrink-0 text-muted" size={18} />
      <div className="min-w-0 flex-1 text-meta leading-tight">
        <span className="block truncate text-fg" title={file.filename}>
          {file.filename}
        </span>
        <span className="block truncate text-faint">
          {attachmentTypeLabel(file.mime)} · {formatAttachmentSize(file.size)}
        </span>
        {file.present ? (
          <span className="mt-1 flex flex-wrap gap-1">
            <button
              aria-label={`Open ${file.filename}`}
              className={cn(
                'inline-flex min-h-[44px] min-w-[44px] items-center gap-1 rounded-control px-2 text-muted hover:bg-surface hover:text-fg',
              )}
              onClick={() => openFileViewer({ daemon: daemon.daemonId, ferret: attachment.ferretId, file })}
              type="button"
            >
              Open
            </button>
          </span>
        ) : (
          <span className="block text-warn" role="status">
            This file is not on this computer
          </span>
        )}
        <AttachmentPlusNote note={plus.note} />
      </div>
      <AttachmentPlusButton
        add={plus.add}
        className="shrink-0 self-start border border-border-soft bg-surface"
        filename={file.filename}
      />
    </div>
  );
}
