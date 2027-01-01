/**
 * The keyboard contract every overlay in this app owes the reader. Ported from
 * kteam `ui/src/hooks/useDialogFocus.ts`.
 *
 * Four things, none of them optional once a container claims `aria-modal="true"`:
 *
 *   ESCAPE     — asks the top overlay to close, including from a focused control.
 *                The caller can require an explicit answer or dismiss action instead.
 *   FOCUS IN   — moving focus into the dialog on open, so a reader who opened it
 *                from the keyboard is inside it rather than behind it.
 *   FOCUS BACK — returning focus to whatever opened it on close or unmount.
 *   TRAP       — Tab cycles within the dialog. `aria-modal` claims the rest of
 *                the page is unreachable; a claim the reader can disprove with
 *                one keystroke is worse than not making it.
 *
 * The trap is returned as an `onKeyDown` for the dialog element rather than
 * installed globally: it must only apply while focus is genuinely inside.
 *
 * ESCAPE IS A STACK, NOT A BROADCAST. Overlays here can genuinely be open at
 * the same time — the session details sheet with the command palette summoned
 * over it is the ordinary case — and every open dialog listening on `document`
 * means one Escape closes all of them at once.
 */

import { type KeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Everything focusable an overlay in this app can contain.
 *
 * `summary` IS ONE OF THEM, and its absence was a real hole rather than a style
 * choice. A `<details>` summary is focusable natively and carries no `tabindex`, so
 * it matched no arm here — and the trap does not merely fail to REACH such an
 * element, it actively `preventDefault()`s Tab past it while the container claims
 * `aria-modal="true"`. Measured on the fold of a drawing that failed: the focusable list
 * was [Source, Reload, Exit], the summary preceded all three in DOM order, and the
 * wrap from Exit landed on Source — so the fold was skipped in both directions and
 * the only way to open it was a pointer.
 *
 * Every dialog in this app that contains a `<details>` had the identical hole, which
 * is why the repair belongs here and not in one component.
 *
 * NO `iframe` ENTRY, and that one IS a decision — a frame that runs code is one:
 * that frame is a separate document with nothing focusable in it, and focus resting
 * there is what stopped Escape reaching the parent. A scrollport, by contrast, needs
 * an explicit `tabIndex={0}` from its own component, because it carries no attribute
 * or tag name any arm here could match. Chromium 127+ focuses such scrollers
 * natively, which is exactly why a browser test would keep looking correct while
 * this list went on skipping them.
 */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * OPEN OVERLAYS, OLDEST FIRST. Exactly one of them — the last — owns Escape.
 *
 * Why a stack and not `stopImmediatePropagation()`: `document` listeners run in
 * REGISTRATION order, and registration order is OPEN order. The sheet that has
 * been open for a minute registered before the palette you just summoned, so it
 * would run first and stop the palette's handler — closing the layer underneath
 * and leaving the top one on screen, which is precisely backwards. Order of
 * arrival is the only thing that decides who is on top, so that is what this
 * models directly.
 *
 * `stopPropagation()` is still called by the winner, for the listeners BELOW
 * document that would otherwise also see the key.
 */
const ESCAPE_LAYERS: object[] = [];

/** Push a layer and return its removal. Removal is by identity and is safe to
 *  call twice (React may run a cleanup after the layer already left). */
export function pushEscapeLayer(token: object): () => void {
  ESCAPE_LAYERS.push(token);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    // `lastIndexOf`, not `indexOf`: identity is unique in practice, but a layer
    // that somehow appears twice must lose its most recent entry, not its first.
    const at = ESCAPE_LAYERS.lastIndexOf(token);
    if (at !== -1) ESCAPE_LAYERS.splice(at, 1);
  };
}

/** True only for the top layer. A layer that is not on the stack at all is not
 *  the top one, even when the stack is empty — a closed dialog owns nothing. */
export function isTopEscapeLayer(token: object): boolean {
  return ESCAPE_LAYERS.length > 0 && ESCAPE_LAYERS[ESCAPE_LAYERS.length - 1] === token;
}

/** The current depth. Never read this to make a rendering decision — it is
 *  module state and does not notify React. */
export function escapeLayerCount(): number {
  return ESCAPE_LAYERS.length;
}

/** The dialog whose focus return is still waiting for its commit to finish. A dialog that opens
 *  in that same commit inherits its opener. Module state like the escape stack, and cleared by
 *  the same microtask that performs (or abandons) the return, so it never outlives a commit. */
interface ClosingDialog {
  readonly previous: HTMLElement | null;
  readonly panel: HTMLElement | null;
}
let closingNow: ClosingDialog | null = null;

export interface DialogFocus {
  /** Spread onto the dialog element: implements the Tab trap. */
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

export function useDialogFocus(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  options: {
    autoFocus?: boolean;
    /** False: no Tab trap (a dialog that does not claim the rest of the page unreachable, because that stays in sight and in use). Default true. */
    trap?: boolean;
    /** An Escape typed INSIDE an element matching this selector is that element's own (a terminal, vim): the dialog leaves it alone. */
    escapeNotFrom?: string;
  } = {},
): DialogFocus {
  const { autoFocus = true, trap = true, escapeNotFrom } = options;

  // `onClose` is read through a ref so the effect below can depend on `open`
  // ALONE. That is not a tidiness preference — it is what keeps the stack
  // honest. Most callers pass an inline arrow, so an `onClose` dependency would
  // tear down and re-register on every render of the owning component, and each
  // re-registration would push that dialog back to the TOP of the stack. A
  // sheet that merely re-rendered would then steal Escape from the palette
  // summoned over it — the exact bug the stack exists to prevent, reintroduced
  // by a dependency array.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  /** This hook instance's identity on the stack. Stable for its whole life, so
   *  StrictMode's setup/cleanup/setup double-invoke re-pushes the same layer
   *  rather than inventing a second one. */
  const layer = useRef<object>({});

  useEffect(() => {
    if (!open) return;
    const token = layer.current;
    const release = pushEscapeLayer(token);
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // ONE LAYER PER ESCAPE. Every open dialog has a listener on `document`;
      // only the topmost one may act on the key, and the others must leave it
      // completely alone — not even `stopPropagation`, or the top layer's own
      // handler could be starved depending on who registered first.
      if (!isTopEscapeLayer(token)) return;
      // A control INSIDE the dialog already used this Escape (a suggestion list shutting, a vim mode leaving its typing mode): it asked
      // for exactly that and no more, so the dialog stays and what was typed with it.
      if (event.defaultPrevented) return;
      // Typed inside a part of the page the dialog does not own (a terminal beside it), where Escape means something there.
      if (
        escapeNotFrom !== undefined &&
        event.target instanceof Element &&
        event.target.closest(escapeNotFrom) !== null
      )
        return;
      // The dialog already handled Escape. Do not also deliver a platform close request to a
      // full-screen dialog underneath (or close two layers from this one keystroke).
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      release();
    };
  }, [open, escapeNotFrom]);

  // Capture the opener before descendant passive effects run. A drawer that
  // deliberately focuses its search input in a child useEffect would otherwise
  // race ahead of a parent passive effect, and the restore would land on the
  // drawer's soon-to-be-removed input instead of on the trigger.
  const focusGeneration = useRef(0);
  useLayoutEffect(() => {
    if (!open) return;
    const generation = ++focusGeneration.current;
    const panel = ref.current;
    // A dialog that closed in THIS commit handed over to this one (a host that shows the next
    // waiting card the moment the first goes): its opener is still the thing the reader was on,
    // and focus has already left it. Inherit that opener, so the last dialog of the chain gives
    // the focus back to the page rather than to a panel that no longer exists.
    const active = document.activeElement as HTMLElement | null;
    const closing = closingNow;
    const handedOver =
      closing !== null && (active === null || active === document.body || closing.panel?.contains(active) === true);
    const previous = closing !== null && handedOver ? closing.previous : active;
    if (autoFocus) {
      // The container itself, not its first control: landing on "Close" is a
      // trap of a different kind (one stray Enter and the dialog is gone).
      // Containers carry tabIndex={-1} for exactly this.
      ref.current?.focus();
    }
    return () => {
      // Cleanup covers both a closing prop and unmount. Return focus only if it is still ours;
      // another surface that took focus must keep it. Retain the panel itself because React may
      // have cleared its ref already when unmounting.
      // Layout cleanup runs during React's mutation phase. React can then restore its selection
      // to a still-mounted hidden menu, undoing a synchronous focus return. Wait until the
      // commit finishes, and let a StrictMode replay or a reopened dialog cancel that return.
      const entry: ClosingDialog = { previous, panel };
      closingNow = entry;
      queueMicrotask(() => {
        if (closingNow === entry) closingNow = null;
        if (focusGeneration.current !== generation) return;
        const now = document.activeElement;
        const ours = now === null || now === document.body || panel?.contains(now) === true;
        if (ours && previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
      });
    };
  }, [open, autoFocus, ref]);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Tab' || !trap) return;
      const root = ref.current;
      if (!root) return;
      const focusable = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        element => element.offsetParent !== null || element === document.activeElement,
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) {
        event.preventDefault();
        root.focus();
        return;
      }
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === root)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [ref, trap],
  );

  return { onKeyDown };
}
