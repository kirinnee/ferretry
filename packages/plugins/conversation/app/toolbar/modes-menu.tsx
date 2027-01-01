/**
 * THE FERRET'S ONE MENU: a single "Options" button at the end of the header's main line (the name and the status), and
 * everything else one click behind it — what a person can do to or learn about this ferret (Ferrets' Actions rows and
 * Info, mounted from {@link FERRET_MENU_SLOT}) and what changes what it is told or may do (Agenda mode, Hypermedia,
 * Passive lessons, Compact memory at, the lessons scan: {@link CONVERSATION_MODES_SLOT}), under a visible "Settings"
 * heading. ("Options", not "Modes": the menu holds actions such as Stop and Rename as well as switches.)
 *
 * Each row is a panel another plugin (or Conversation) contributes; this menu only mounts the two slots. It is a popover
 * under the button on a desktop and the app's bottom sheet on a phone, and drawn only where some usable panel is
 * contributed — a daemon with nothing to offer shows no button at all.
 *
 * A closed menu reads ahead: in the first quiet moment on this ferret the panels are mounted, shut, and ask only for what this device does not
 * keep (`ReadAhead`), so the menu stands filled at the press; its first opening asks everything again. They stay mounted (shut, not gone) in one element this menu owns and moves between the popover and the phone sheet (a bottom sheet draws nothing
 * once shut, so mounting the panels in it would drop them), so a save that is refused, a passkey that is dismissed or a "takes effect at the next launch" that arrives after
 * the person clicked away is still said, and a dialog a panel opened (Info, a form, the lessons scan) is not closed under
 * them. What a panel must show outside the menu it draws through `Floating`, which this menu points at the page's
 * body: a dialog inside the phone sheet would otherwise be boxed in by its transform, and one inside the shut menu hidden.
 */

import { PanelSlot, ReadAhead, useQuietMoment, useRulesEntry, useSlotHasUsablePanels } from '@ferretry/app';
import { BottomSheet, FloatingHost, useDialogFocus, useLayoutMode, useScrimDismiss } from '@ferretry/app/ui';
import { FERRET_MENU_SLOT } from '@ferretry/core-ferrets/contract';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CONVERSATION_MODES_SLOT } from '../../contract/index.ts';
import './modes-menu.css';

/** Where the popover hangs: under the button, right edges aligned, never off screen. */
const placementUnder = (button: HTMLElement | null): { readonly top: number; readonly right: number } => {
  const rect = button?.getBoundingClientRect();
  const width = typeof window === 'undefined' ? 0 : window.innerWidth;
  return { top: Math.round((rect?.bottom ?? 0) + 6), right: Math.max(8, Math.round(width - (rect?.right ?? width))) };
};

export function ModesMenu({
  daemon,
  ferret,
  moved = false,
}: {
  readonly daemon: string;
  readonly ferret: string;
  /** The ferret went to another machine: the menu is offered no more, but a dialog it opened stays (the receipt of that move). */
  readonly moved?: boolean;
}) {
  const id = useId();
  const phone = useLayoutMode() === 'drawer';
  const hasFerretRows = useSlotHasUsablePanels(daemon, FERRET_MENU_SLOT);
  const hasModes = useSlotHasUsablePanels(daemon, CONVERSATION_MODES_SLOT);
  const rules = useRulesEntry(ferret);
  const offered = hasFerretRows || hasModes || rules !== undefined;
  const [asked, setOpen] = useState(false);
  const open = asked && !moved;
  // Mounted in the first quiet moment or on the first opening, whichever comes first, and kept (see the file's note).
  const [opened, setOpened] = useState(false);
  const quiet = useQuietMoment(ferret);
  // The element the panels are mounted in; the popover or the open sheet adopts it, a shut sheet lets it go (unattached,
  // but still mounted: a portal into it keeps every panel's state and its pending saves).
  const [holder] = useState<HTMLElement | null>(() =>
    typeof document === 'undefined' ? null : document.createElement('div'),
  );
  const adopt = (node: HTMLElement | null): void => {
    if (node !== null && holder !== null && holder.parentNode !== node) node.appendChild(holder);
  };
  const [place, setPlace] = useState<{ readonly top: number; readonly right: number }>({ top: 0, right: 8 });
  const button = useRef<HTMLButtonElement | null>(null);
  const popover = useRef<HTMLDivElement | null>(null);
  const close = useCallback((): void => setOpen(false), []);
  const { onKeyDown } = useDialogFocus(open && !phone, popover, close);
  const scrim = useScrimDismiss(close);
  if (!offered || (moved && !opened)) return null;

  const floating = typeof document === 'undefined' ? null : document.body;
  const body =
    opened || quiet ? (
      <ReadAhead ahead={!opened}>
        <FloatingHost dismiss={close} element={floating} open={open}>
          {rules === undefined ? null : (
            <section aria-label="Rules" className="fy-modes__section" data-modes-section="rules">
              <button
                className="kt-btn kt-btn--sm"
                data-modes-rules=""
                data-variant="ghost"
                onClick={() => {
                  close();
                  rules.open();
                }}
                type="button"
              >
                {`Rules (${String(rules.count)})`}
              </button>
            </section>
          )}
          {hasFerretRows ? (
            <section aria-label="This ferret" className="fy-modes__section" data-modes-section="ferret">
              <PanelSlot daemon={daemon} slot={FERRET_MENU_SLOT} subject={ferret} />
            </section>
          ) : null}
          {hasModes ? (
            <section aria-label="Settings" className="fy-modes__section" data-modes-section="modes">
              <h3 className="fy-modes__heading">Settings</h3>
              <p className="fy-modes__hint">Change what this ferret is told or may do.</p>
              <PanelSlot daemon={daemon} slot={CONVERSATION_MODES_SLOT} subject={ferret} />
            </section>
          ) : null}
        </FloatingHost>
      </ReadAhead>
    ) : null;
  const mounted: ReactNode = holder === null || body === null ? null : createPortal(body, holder);
  return (
    <div className="fy-modes" data-modes-menu="" hidden={moved}>
      {mounted}
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="kt-btn kt-btn--sm"
        data-modes-trigger=""
        data-variant="ghost"
        onClick={() => {
          setPlace(placementUnder(button.current));
          setOpened(true);
          setOpen(current => !current);
        }}
        ref={button}
        type="button"
      >
        <SlidersHorizontal aria-hidden="true" size={14} />
        <span>Options</span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {open && !phone ? <div aria-hidden="true" className="fy-modes__scrim" {...scrim} /> : null}
      {opened && !phone ? (
        <div
          aria-label="Options"
          aria-modal="false"
          className="fy-modes__popover kt-panel"
          data-modes-body=""
          hidden={!open}
          id={id}
          onKeyDown={onKeyDown}
          ref={popover}
          role="dialog"
          style={place}
          tabIndex={-1}
        >
          <div ref={adopt} />
        </div>
      ) : null}
      {phone ? (
        <BottomSheet
          closeLabel="Close options"
          id={id}
          onClose={close}
          open={open}
          ariaLabel="Options"
          panelClassName="bg-surface"
        >
          <div className="fy-modes__sheet min-h-0 flex-1 overflow-y-auto" data-modes-body="">
            <div ref={adopt} />
          </div>
        </BottomSheet>
      ) : null}
    </div>
  );
}
