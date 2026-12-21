/**
 * THE ONE "⋯" MENU ON A MESSAGE THE PERSON SENT (the foot of a user row in the transcript). It replaces the lone Fork button
 * the row used to carry (owner, 10 Dec 2026: "the fork button doesn't need to be there — add a context menu or triple dot
 * for operations"): the row now shows one quiet "⋯", and the operations live behind it.
 *
 *   - Fork from here… opens the fork dialog on this message: the form lists what was said, opened on this one, and the
 *     fork keeps the conversation through the end of its turn. Offered only where this device may fork on the machine.
 *   - Copy message puts the words on the clipboard.
 *
 * REACHABLE EVERY WAY: the button is a real button (Tab, Enter, Space; the menu has roving focus and Escape), a tap opens it
 * on a phone, and a right-click on the message, or the Menu key / Shift+F10 on the focused button, opens the same menu. A held
 * finger is NOT an opener here: in a transcript a long press is how a reader selects text, and a right-click on selected text
 * keeps the browser's own menu so Copy still copies the selection.
 *
 * Drawn only inside a chat that says which ferret it is (`RowSlotProvider`).
 */

import {
  browserClipboardWriter,
  ContextMenu,
  type ContextMenuItem,
  type MenuAnchor,
  useInputModality,
} from '@ferretry/app/ui';
import { Copy, Ellipsis, GitFork } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRowSlotPlace } from '../chat/row-slots.tsx';
import { LazyForkDialog, prefetchForkDialog, useForkControl } from './fork-control.ts';

/** What the menu says for each of its entries; the words a reader sees and a test looks for. */
const MESSAGE_MENU_WORDS = {
  button: 'Message actions',
  fork: 'Fork from here…',
  copy: 'Copy message',
} as const;

export function MessageMenu({
  offsets,
  text,
  sourceIdentity,
}: {
  readonly offsets: readonly number[];
  readonly text: string;
  readonly sourceIdentity?: string | undefined;
}) {
  const place = useRowSlotPlace();
  const control = useForkControl();
  const modality = useInputModality();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  // The row's offsets as they were when it was clicked, so a chat that redraws under the open form does not re-read it.
  const [opened, setOpened] = useState<{ readonly at: readonly number[]; readonly identity?: string } | null>(null);
  const canFork = control.shown && offsets.length > 0;
  const copyable = text.trim() !== '';

  // A right-click anywhere on the message opens the menu where the pointer is. Not while words are selected: the browser's own
  // menu (with its Copy for that selection) is then the better answer.
  useEffect(() => {
    const message = trigger.current?.closest('article');
    if (message === null || message === undefined) return;
    const onContext = (event: MouseEvent): void => {
      if ((window.getSelection()?.toString() ?? '') !== '') return;
      event.preventDefault();
      setAnchor({ x: event.clientX, y: event.clientY });
    };
    message.addEventListener('contextmenu', onContext);
    return () => message.removeEventListener('contextmenu', onContext);
  }, []);

  // A menu entry that opens something keeps focus for itself (the menu does not hand it back), so by the time the lazy form
  // draws, focus is already on the page and the form would "return" it to nowhere. When the form closes, the "⋯" that opened
  // it is where the reader was.
  const formWasOpen = useRef(false);
  useEffect(() => {
    if (opened !== null) formWasOpen.current = true;
    else if (formWasOpen.current) {
      formWasOpen.current = false;
      trigger.current?.focus();
    }
  }, [opened]);

  // The menu is open: Fork may be next, so the dialog starts loading now and is there by the time it is picked.
  useEffect(() => {
    if (anchor !== null && canFork) prefetchForkDialog();
  }, [anchor, canFork]);

  const items = useMemo<readonly ContextMenuItem[]>(
    () => [
      ...(canFork
        ? [
            {
              key: 'fork',
              label: MESSAGE_MENU_WORDS.fork,
              icon: <GitFork aria-hidden="true" size={14} />,
              disabled: !control.enabled,
              ...(control.enabled || control.note === undefined ? {} : { hint: control.note }),
              onSelect: () =>
                setOpened({ at: offsets, ...(sourceIdentity === undefined ? {} : { identity: sourceIdentity }) }),
            },
          ]
        : []),
      ...(copyable
        ? [
            {
              key: 'copy',
              label: MESSAGE_MENU_WORDS.copy,
              icon: <Copy aria-hidden="true" size={14} />,
              onSelect: () => {
                // A blocked clipboard is not worth an alert: the words are on screen and can be selected.
                void browserClipboardWriter()(text).catch(() => undefined);
              },
            },
          ]
        : []),
    ],
    [canFork, control.enabled, control.note, copyable, offsets, text, sourceIdentity],
  );

  if (place === null || items.length === 0) return null;
  return (
    <>
      <button
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label={MESSAGE_MENU_WORDS.button}
        className="fy-ledger-more fy-message-more"
        data-message-more=""
        onClick={() => {
          const box = trigger.current?.getBoundingClientRect();
          setAnchor({ x: box?.right ?? 0, y: (box?.bottom ?? 0) + 4 });
        }}
        ref={trigger}
        title={MESSAGE_MENU_WORDS.button}
        type="button"
      >
        <Ellipsis aria-hidden="true" size={16} />
      </button>
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel={MESSAGE_MENU_WORDS.button}
        items={items}
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        touch={modality.touchAffected}
        triggerRef={trigger}
      />
      {opened === null ? null : (
        <LazyForkDialog
          at={opened.at}
          identity={opened.identity}
          ferret={place.ferret}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
