/**
 * THE MESSAGE BOX OF THE FIRST STEP: the chat's own box when a plugin contributes one to `ferrets.message-box`, today's textarea when none
 * does, while it fails, or when the plugin is off. The words are the step's own either way. The step's footer carries the one Start, so the
 * box draws none of its own (`sendFromHost`) and the footer's press raises the counter that sends.
 */
import { PanelSlot, useSlotHasUsablePanels, useSlotPanels } from '@ferretry/app';
import {
  FIRST_MESSAGE_FILES,
  MESSAGE_BOX_SLOT,
  type MessageBoxFile,
  type MessageBoxSlotProps,
} from '@ferretry/core-ferrets/contract';
import { type ReactNode, useEffect, useRef, useState } from 'react';

export interface FirstMessageBoxProps {
  readonly daemon: string;
  readonly words: string;
  readonly onWords: (words: string) => void;
  readonly placeholder: string;
  readonly labelledBy: string;
  /** Why nothing can be sent yet; while set, neither the key nor the footer's Start sends. */
  readonly blocked?: string | undefined;
  readonly busy: boolean;
  /** Raised by the footer's Start. */
  readonly press: number;
  readonly onFiles: (files: readonly { readonly name: string; readonly size: number }[]) => void;
  /** Resolved = taken; rejected = its sentence stands in the box. */
  readonly onSend: (files: readonly MessageBoxFile[]) => Promise<void>;
  /** Today's textarea. */
  readonly fallback: ReactNode;
  /** Told whether the shared box is the one on screen (the footer's press then goes through it). */
  readonly onDrawn: (drawn: boolean) => void;
}

export function FirstMessageBox(props: FirstMessageBoxProps): ReactNode {
  const { daemon, fallback, onDrawn, press, ...rest } = props;
  const offered = useSlotHasUsablePanels(daemon, MESSAGE_BOX_SLOT);
  const placed = useSlotPanels(MESSAGE_BOX_SLOT, daemon);
  const [failed, setFailed] = useState(false);
  const drawn = offered && !failed && placed.length > 0;
  // Told when the box appears or goes, not at every drawing of the page: the page's callback is a new one each time.
  const drawnTold = useRef(onDrawn);
  drawnTold.current = onDrawn;
  useEffect(() => drawnTold.current(drawn), [drawn]);
  // A press while the box is still on its way (its code loads) is kept: the box takes the count it first sees as nothing pressed, so it is handed
  // the newer one only once it stands, which is when it first tells its files.
  const [stands, setStands] = useState(false);
  if (stands && !drawn) setStands(false);
  const handed = useRef(press);
  if (stands) handed.current = press;
  if (!drawn) return fallback;
  // Exactly ONE panel of the slot: a second plugin must not draw a second box.
  const only = placed[0];
  const slotProps: MessageBoxSlotProps = {
    formKey: 'first-ferret-step',
    words: rest.words,
    onWords: rest.onWords,
    sendLabel: 'Start ferret',
    placeholder: rest.placeholder,
    labelledBy: rest.labelledBy,
    ...(rest.blocked === undefined ? {} : { blocked: rest.blocked }),
    busy: rest.busy,
    sendFromHost: handed.current,
    files: FIRST_MESSAGE_FILES,
    onFiles: files => {
      setStands(true);
      rest.onFiles(files);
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
