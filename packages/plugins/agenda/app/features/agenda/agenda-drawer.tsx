/**
 * THE LIST THE AGENDA CHIP OPENS: a raised sheet that grows upward out of the chip, over the messages and never over the message box, as wide as
 * the message column. The chat stays as it is behind it (its scroll place, its draft); the messages are dimmed (`agenda-chip.css`).
 *
 * It draws the rows the chip counted, handed to it, and reads no list itself: the number on the chip is the number of rows here (only the round
 * of a Got it is read, for its button). The X, Escape, the phone's Back and a press above the message box close it; words can still be typed
 * while it is open, so it is no modal and traps nothing.
 */

import { X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { boardOf } from '../../lib/ask-answer.ts';
import type { ChipCount } from '../../lib/chip-count.ts';
import { type AskGroup, questionsFirst } from '../../lib/group-asks.ts';
import type { AskRow } from '../../../contract/index.ts';
import { Button, useBackDismiss, useDialogFocus } from '../../shell.ts';
import { useFerretRows } from './ferret-rows.tsx';

/** The questions, then the Got its; inside each urgent first, then the one that waits longest: what a person reads first is what has waited for them most. */
const oldestFirst = (rows: readonly AskRow[]): readonly AskRow[] =>
  questionsFirst([...rows].sort((a, b) => b.urgency - a.urgency || Date.parse(a.at) - Date.parse(b.at)));

/** Whether a scroller has more below what it shows, so a soft edge can say so. */
const useMoreBelow = () => {
  const box = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const at = box.current;
    if (at !== null) setMore(at.scrollHeight - at.scrollTop - at.clientHeight > 2);
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  return { box, more, measure };
};

/**
 * The dim behind the list: the layer draws it ITSELF, over the message log's one cell and nothing else (the head, the chip and the message box stay
 * clear). The log is read for its box only; no selector reaches from the chat into this list, so the chat is never restyled when the list opens.
 * It is placed in the layer's own coordinates and follows the log's size (a phone's keyboard, a turned screen).
 */
const useDim = (layer: React.RefObject<HTMLDivElement | null>) => {
  const dim = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const at = layer.current;
    const log = [...(at?.closest('.kt-chat-surface')?.children ?? [])].find(each =>
      each.classList.contains('fy-chat-log'),
    );
    const mark = dim.current;
    if (at === undefined || at === null || mark === null || log === undefined) return undefined;
    const place = (): void => {
      const from = at.getBoundingClientRect();
      const box = log.getBoundingClientRect();
      mark.style.top = `${box.top - from.top}px`;
      mark.style.left = `${box.left - from.left}px`;
      mark.style.width = `${box.width}px`;
      mark.style.height = `${box.height}px`;
      mark.hidden = false;
    };
    place();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    watch?.observe(log);
    watch?.observe(at);
    window.addEventListener('resize', place);
    return () => {
      watch?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [layer]);
  return dim;
};

export function AgendaDrawer({
  runtime,
  id,
  groups,
  count,
  onOpen,
  onAll,
  onClose,
}: {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  readonly groups: readonly AskGroup[];
  readonly count: ChipCount;
  readonly onOpen: (row: AskRow, board: string) => void;
  /** Given while more items wait than the rows here: the way to all of them, so an old one is never out of sight without a word. */
  readonly onAll?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const layer = useRef<HTMLDivElement | null>(null);
  const sheet = useRef<HTMLElement | null>(null);
  const { box, more, measure } = useMoreBelow();
  const dim = useDim(layer);
  const { draw, menu } = useFerretRows({
    runtime,
    rows: groups.flatMap(group => group.rows),
    held: false,
    onOpen: row => onOpen(row, boardOf(row)),
  });
  // Escape (one layer at a time), focus in and focus back to the chip. Its Tab trap is not used: the message box stays in reach.
  useDialogFocus(true, sheet, onClose);
  useBackDismiss(true, onClose);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent): void => {
      const at = layer.current;
      // A press in the SHEET is the sheet's; a press on the dim (the layer's too, but the messages' place) is outside and closes.
      if (at === null || (event.target instanceof Node && sheet.current?.contains(event.target) === true)) return;
      // A row's menu is drawn at the end of the page, not in here: a press in it, or beside it to close it, is the menu's alone.
      if (
        event.target instanceof Element &&
        event.target.closest('[data-context-menu], [data-context-menu-dismiss]') !== null
      )
        return;
      // At or under the chip's row is the message box and what stands around it: that stays usable.
      if (event.clientY < at.getBoundingClientRect().bottom) close.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, []);
  const mine = count.parts.find(part => part.id === 'needs-you');
  return (
    <div className="fy-agenda-layer" ref={layer}>
      <div aria-hidden="true" className="fy-agenda-dim" data-agenda-dim="" hidden ref={dim} />
      <section
        aria-label="This ferret’s agenda"
        className="fy-agenda-drawer"
        data-agenda-drawer=""
        id={id}
        ref={sheet}
        role="dialog"
        tabIndex={-1}
      >
        <header className="fy-agenda-drawer__head">
          <h2 className="fy-agenda-drawer__title">
            Agenda
            <span className="fy-agenda-drawer__count" data-needs={mine === undefined ? undefined : ''}>
              {mine === undefined ? 'Nothing needs you' : mine.text}
            </span>
          </h2>
          <Button
            aria-label="Close the agenda"
            className="fy-agenda-drawer__close"
            data-agenda-drawer-close=""
            onClick={onClose}
            type="button"
            variant="quiet"
          >
            <X aria-hidden="true" size={18} />
          </Button>
        </header>
        <div className="fy-agenda-drawer__list" data-more={more ? '' : undefined} onScroll={measure} ref={box}>
          {groups.map(group => (
            <section aria-label={group.title} className="fy-asks__group" data-asks-group={group.id} key={group.id}>
              {/* One group needs no heading: the head above has said it. */}
              {groups.length === 1 ? null : (
                <h3 className="fy-asks__group-title">
                  {group.title}{' '}
                  <span className="fy-asks__count">{count.parts.find(part => part.id === group.id)?.number}</span>
                </h3>
              )}
              {draw(oldestFirst(group.rows))}
            </section>
          ))}
          {onAll === undefined ? null : (
            <button className="fy-asks__more" data-agenda-drawer-all="" onClick={onAll} type="button">
              More items wait. See all in the Agenda
            </button>
          )}
        </div>
        {menu}
      </section>
    </div>
  );
}
