import type { InitialAttachment } from '../ports/lifecycle.port.ts';

/**
 * The message box of a FIRST message (the new-ferret page, the project's first-ferret step): Conversation contributes the chat's own box, so
 * what a person can do there (files by a button, paste and drop, @ and # as in the chat, dictation) is the same box and not a second one beside it.
 * A host takes EXACTLY ONE panel of this slot; with none (Conversation off, the box still loading, or one that threw) the host draws today's
 * plain textarea, and since the host owns the words nothing typed is lost in either case.
 *
 * The host owns the words (it keeps them per machine, over a reload, and needs them live to gate its Start); the box only edits them. Enter makes a new line:
 * only the send button or Ctrl/Cmd+Enter sends, because here a send starts a ferret and costs quota. A box never sends by itself or by voice.
 */
export const MESSAGE_BOX_SLOT = 'ferrets.message-box' as const;

/** One file the box hands over at the send: read once, when it is sent (never earlier, and never kept by the box after a send was taken). */
export interface MessageBoxFile {
  readonly name: string;
  readonly type: string;
  readonly blob: Blob;
}

/** What a host hands its message box. Plain data and callbacks: no framework type. */
export interface MessageBoxSlotProps {
  /**
   * The host's key of its form (the kept form's id; the setup step's own name). The box keeps the files it holds under it, so files added
   * for one form are never shown or sent from another.
   */
  readonly formKey: string;
  /** The words, the host's own: the box shows exactly these and tells every change through {@link onWords}. */
  readonly words: string;
  readonly onWords: (words: string) => void;
  /** What the send button says ("Start"). */
  readonly sendLabel: string;
  readonly placeholder?: string;
  /** The id of the element that names the box for a screen reader (the host's own label). */
  readonly labelledBy?: string;
  /** A sentence saying why nothing can be sent yet (no folder, no runtime): while it is set, neither the key nor the button sends. */
  readonly blocked?: string;
  /** A send is on its way: nothing can be changed, added or sent again. */
  readonly busy?: boolean;
  /** Offers dictation: it only writes words into the box (no hands-free, no sending by voice). */
  readonly dictation?: boolean;
  /**
   * Files may be added, within these limits, refused with a sentence at the moment one is added. Absent: no files at all (no plus, a paste or a
   * drop of a file does nothing).
   */
  readonly files?: { readonly max: number; readonly maxTotalBytes: number };
  /**
   * The host has a Start of its own (a footer button it cannot move into the box) and raises this counter each time it is pressed: the box then
   * sends exactly as its own button would, with the same blocked rule and the same promise. Set, even at 0, the box draws no send button of its
   * own: one Start on a page, not two. Absent, the box carries the Start. With it set the box draws no refusal sentence of its own for a send (the promise still rejects, words and files stay).
   */
  readonly sendFromHost?: number;
  /** Told which files the box holds, at first and on every change, so the host can say what they mean for it (not kept over a reload, needs words). */
  readonly onFiles?: (files: readonly { readonly name: string; readonly size: number }[]) => void;
  /**
   * The person pressed send: the host takes the files and the words it holds. RESOLVED = the host took it, the box empties its files. REJECTED = the
   * rejection's sentence stands in the box and the words and files stay, in the same order with the same bytes, so a second press is the same request.
   */
  readonly onSend: (files: readonly MessageBoxFile[]) => Promise<void>;
  /** Told when the box could not be drawn (it threw): the host goes on with its plain textarea and the words it already holds. */
  readonly onPanelFailed?: () => void;
}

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

export function isMessageBoxSlotProps(props: unknown): props is MessageBoxSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const candidate = props as Record<string, unknown>;
  return (
    typeof candidate.formKey === 'string' &&
    typeof candidate.words === 'string' &&
    typeof candidate.onWords === 'function' &&
    typeof candidate.sendLabel === 'string' &&
    typeof candidate.onSend === 'function'
  );
}

export default { slot: MESSAGE_BOX_SLOT } as const;
