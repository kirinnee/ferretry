/**
 * THE MESSAGE BOX OF A FIRST MESSAGE, as the new-ferret page and the project's first step draw it: the chat's own box when a plugin
 * contributes one to `ferrets.message-box` (files by the plus, paste and drop, the @ and # lists), and today's plain textarea when none does,
 * while it fails, or when the plugin is off. The words are the page's own either way, so a switch between the two loses nothing.
 */
import { PanelSlot, useSlotHasUsablePanels, useSlotPanels } from '@ferretry/app';
import {
  FIRST_MESSAGE_FILES,
  MESSAGE_BOX_SLOT,
  type MessageBoxFile,
  type MessageBoxSlotProps,
  toInitialAttachments,
} from '@ferretry/core-ferrets/contract';
import { type ReactNode, useEffect, useRef, useState } from 'react';

export { toInitialAttachments };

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
  /** The host's own Start was pressed (a footer button): see the slot's `sendFromHost`. Absent, the box carries its own Start. */
  readonly sendFromHost?: number;
  /** The key of this form: the box keeps its files under it. */
  readonly formKey: string;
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
  // Told when the box appears or goes, not at every drawing of the page: the page's callback is a new one each time.
  const drawnTold = useRef(onDrawn);
  drawnTold.current = onDrawn;
  useEffect(() => drawnTold.current?.(drawn), [drawn]);
  // A press while the box is still on its way (its code loads) is kept: the box takes the count it first sees as nothing pressed, so it is handed
  // the newer one only once it stands, which is when it first tells its files.
  const [stands, setStands] = useState(false);
  if (stands && !drawn) setStands(false);
  const handed = useRef(rest.sendFromHost);
  if (stands) handed.current = rest.sendFromHost;
  if (!drawn) return fallback;
  // Exactly ONE panel of the slot: a second plugin must not draw a second box.
  const only = placed[0];
  const slotProps: MessageBoxSlotProps = {
    formKey: rest.formKey,
    words: rest.words,
    onWords: rest.onWords,
    sendLabel: rest.sendLabel,
    placeholder: rest.placeholder,
    ...(rest.labelledBy === undefined ? {} : { labelledBy: rest.labelledBy }),
    ...(rest.blocked === undefined ? {} : { blocked: rest.blocked }),
    busy: rest.busy,
    ...(handed.current === undefined ? {} : { sendFromHost: handed.current }),
    files: FIRST_MESSAGE_FILES,
    onFiles: files => {
      setStands(true);
      rest.onFiles?.(files);
    },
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
