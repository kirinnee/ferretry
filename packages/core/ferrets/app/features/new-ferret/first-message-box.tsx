/**
 * THE MESSAGE BOX OF A FIRST MESSAGE, as the new-ferret page and the project's first step draw it: the chat's own box when a plugin
 * contributes one to `ferrets.message-box` (files by the plus, paste and drop, the @ and # lists), and today's plain textarea when none does,
 * while it fails, or when the plugin is off. The words are the page's own either way, so a switch between the two loses nothing.
 */
import { PanelSlot, useSlotHasUsablePanels, useSlotPanels } from '@ferretry/app';
import {
  type InitialAttachment,
  MESSAGE_BOX_SLOT,
  type MessageBoxFile,
  type MessageBoxSlotProps,
} from '@ferretry/core-ferrets/contract';
import { type ReactNode, useEffect, useState } from 'react';

/** What one first message may carry: the limits of the start call, below the size a body can travel (about 23 MiB of files after base64). */
export const FIRST_MESSAGE_FILES = { max: 16, maxTotalBytes: 20 * 1024 * 1024 } as const;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

/** The files a send carries, read now (once, at the send) into what the start call takes. */
export async function toInitialAttachments(files: readonly MessageBoxFile[]): Promise<readonly InitialAttachment[]> {
  return await Promise.all(
    files.map(async file => ({
      filename: file.name,
      ...(file.type === '' ? {} : { mime: file.type }),
      base64: toBase64(new Uint8Array(await file.blob.arrayBuffer())),
    })),
  );
}

export interface FirstMessageBoxProps {
  readonly daemon: string;
  readonly words: string;
  readonly onWords: (words: string) => void;
  readonly sendLabel: string;
  readonly placeholder: string;
  /** The id of the page's own label for the box. */
  readonly labelledBy?: string;
  /** Why nothing can be sent yet; while set, neither the key nor the button sends. */
  readonly blocked?: string | undefined;
  readonly busy: boolean;
  readonly onFiles?: (files: readonly { readonly name: string; readonly size: number }[]) => void;
  /** Resolved = taken; rejected = its sentence stands in the box. */
  readonly onSend: (files: readonly MessageBoxFile[]) => Promise<void>;
  /** Today's textarea: drawn when no box is offered, while it fails. */
  readonly fallback: ReactNode;
  /**
   * Told whether the shared box is the one on screen. It carries its own Start (one Start on the page, not two), so the page leaves its own
   * button out while this is true.
   */
  readonly onDrawn?: (drawn: boolean) => void;
}

export function FirstMessageBox(props: FirstMessageBoxProps): ReactNode {
  const { daemon, fallback, onDrawn, ...rest } = props;
  const offered = useSlotHasUsablePanels(daemon, MESSAGE_BOX_SLOT);
  const placed = useSlotPanels(MESSAGE_BOX_SLOT, daemon);
  const [failed, setFailed] = useState(false);
  const drawn = offered && !failed && placed.length > 0;
  useEffect(() => onDrawn?.(drawn), [drawn, onDrawn]);
  if (!drawn) return fallback;
  // Exactly ONE panel of the slot: a second plugin must not draw a second box.
  const only = placed[0];
  const slotProps: MessageBoxSlotProps = {
    words: rest.words,
    onWords: rest.onWords,
    sendLabel: rest.sendLabel,
    placeholder: rest.placeholder,
    ...(rest.labelledBy === undefined ? {} : { labelledBy: rest.labelledBy }),
    ...(rest.blocked === undefined ? {} : { blocked: rest.blocked }),
    busy: rest.busy,
    files: FIRST_MESSAGE_FILES,
    ...(rest.onFiles === undefined ? {} : { onFiles: rest.onFiles }),
    onSend: rest.onSend,
    onPanelFailed: () => setFailed(true),
  };
  return (
    <PanelSlot
      daemon={daemon}
      include={panel => panel.plugin === only?.plugin && panel.id === only.id}
      onPanelFailed={() => setFailed(true)}
      props={slotProps as unknown as Readonly<Record<string, unknown>>}
      slot={MESSAGE_BOX_SLOT}
    />
  );
}
