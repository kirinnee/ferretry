/**
 * The sheets an MCP App can make the PARENT draw: a tool call to approve, and a link to open.
 *
 * THEY LIVE OUTSIDE THE FRAME, in this document, drawn by this code from facts the bridge parsed — never from markup
 * the app supplied. That is the whole point: the app cannot restyle, cover or auto-click them. The call sheet shows
 * the server, the tool and EVERY argument as the JSON that would be sent (a cut-off argument is an argument the
 * person did not agree to; past `argumentsReviewBytes` the call is denied before any sheet), with the size, and with
 * control / bidi characters written out as `\uXXXX`. The focused button is always the refusal, and Escape refuses.
 *
 * AN APP CANNOT TIME A CLICK INTO CONSENT (the "double-click to open" attack). The app controls WHEN a sheet appears
 * and used to control WHERE it sat (through its own height). So:
 *  1. the sheet is drawn in a FIXED overlay on `document.body` (`McpAppSheetLayer`) — the frame's height cannot move it;
 *  2. every button that says yes is DISABLED for `CONSENT_ARM_MS` after the sheet mounts, and again after any layout
 *     change while it is open (the sheet resizing, the viewport resizing) — the way browser permission prompts do;
 *  3. a pointer activation counts only if its `pointerdown` started AFTER the buttons were enabled, so a click that
 *     began before (or while) the sheet appeared never lands; a keyboard activation needs the buttons enabled;
 *  4. the bridge ignores `size-changed` while a sheet is open (`mcp-app-bridge.ts`);
 *  5. ONE SHEET PER DOCUMENT: sheets from different hosts queue (FIFO) in a module-level coordinator and only the head
 *     renders. The next one mounts — and so arms FRESH — only after the head closes, so a double-click can never
 *     dismiss one sheet and land on another that was already armed underneath;
 *  6. a sheet also re-arms when the tab becomes visible again and when the window regains focus.
 * Deny is never disabled and never guarded.
 */
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { McpAppConsent, McpAppToolRequest } from './mcp-app-bridge.ts';
import { argumentsForReview, escapeUnsafe } from './mcp-app-wire.ts';
import './mcp-app.css';

/** How long the yes-buttons stay disabled after a sheet appears or its layout changes. */
export const CONSENT_ARM_MS = 750;

export type McpAppSheet =
  | {
      readonly kind: 'call';
      readonly request: McpAppToolRequest;
      /** False when there is no run or server identity to scope "this tool" to: the button is not offered. */
      readonly canRemember: boolean;
      readonly answer: (answer: McpAppConsent) => void;
    }
  | { readonly kind: 'link'; readonly url: string; readonly answer: (yes: boolean) => void };

interface SheetProps {
  readonly appName: string;
  readonly sheet: McpAppSheet;
  /** Shortened for tests; the product passes nothing. */
  readonly armMs?: number;
}

/** Every layer that wants to show a sheet, in the order it asked. Only the first draws. */
const queue: object[] = [];
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const head = (): object | null => queue[0] ?? null;

/** One identity per sheet object, so a NEW sheet remounts the view: its timers, press marks and focus start over. */
const sheetKeys = new WeakMap<McpAppSheet, number>();
let nextSheetKey = 0;
const sheetKey = (sheet: McpAppSheet): number => {
  const known = sheetKeys.get(sheet);
  if (known !== undefined) return known;
  nextSheetKey += 1;
  sheetKeys.set(sheet, nextSheetKey);
  return nextSheetKey;
};

/**
 * The sheet inside a fixed overlay on the document body, so nothing in the transcript can move or cover it. Only the
 * layer at the head of the document's queue draws; the rest wait, and draw (disarmed) once those before them close.
 */
export function McpAppSheetLayer(props: SheetProps) {
  const [ticket] = useState(() => ({}));
  const current = useSyncExternalStore(subscribe, head, head);
  useEffect(() => {
    queue.push(ticket);
    changed();
    return () => {
      const at = queue.indexOf(ticket);
      if (at >= 0) queue.splice(at, 1);
      changed();
    };
  }, [ticket]);
  if (current !== ticket) return null;
  const view = <McpAppSheetView key={sheetKey(props.sheet)} {...props} />;
  return typeof document === 'undefined' ? view : createPortal(view, document.body);
}

export function McpAppSheetView({ appName: rawName, sheet, armMs = CONSENT_ARM_MS }: SheetProps) {
  const appName = escapeUnsafe(rawName);
  const refuse = useRef<HTMLButtonElement | null>(null);
  const root = useRef<HTMLElement | null>(null);
  const [armed, setArmed] = useState(false);
  /** When the yes-buttons were last enabled (`null` while disabled), and when the current pointer press began. */
  const armedAt = useRef<number | null>(null);
  const downAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const rearm = useCallback((): void => {
    clearTimeout(timer.current);
    armedAt.current = null;
    downAt.current = null;
    setArmed(false);
    timer.current = setTimeout(() => {
      armedAt.current = performance.now();
      setArmed(true);
    }, armMs);
  }, [armMs]);

  // A NEW sheet replaces this one: start disarmed and re-focus the safe button, though the body never reads `sheet`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sheet` is the trigger, not a value read
  useEffect(() => {
    rearm();
    refuse.current?.focus();
    return () => clearTimeout(timer.current);
  }, [sheet, rearm]);

  // Any layout change while open disarms again.
  useEffect(() => {
    const element = root.current;
    let first = true;
    const observer =
      typeof ResizeObserver === 'undefined' || element === null
        ? null
        : new ResizeObserver(() => {
            // The observer reports once on `observe`; that is the mount, already covered.
            if (first) first = false;
            else rearm();
          });
    if (element !== null) observer?.observe(element);
    // Coming back to the tab or the window is a change of context too: a press that began elsewhere must not land.
    const shown = (): void => {
      if (document.visibilityState === 'visible') rearm();
    };
    window.addEventListener('resize', rearm);
    window.addEventListener('focus', rearm);
    document.addEventListener('visibilitychange', shown);
    window.visualViewport?.addEventListener('resize', rearm);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', rearm);
      window.removeEventListener('focus', rearm);
      document.removeEventListener('visibilitychange', shown);
      window.visualViewport?.removeEventListener('resize', rearm);
    };
  }, [rearm]);

  const deny = (): void => (sheet.kind === 'call' ? sheet.answer('deny') : sheet.answer(false));

  /** Pointer: the press must have begun after the buttons were enabled. Keyboard (`detail` 0): they must be enabled. */
  const accepted = (event: { readonly detail: number }): boolean => {
    const enabledAt = armedAt.current;
    const pressedAt = downAt.current;
    downAt.current = null;
    if (enabledAt === null) return false;
    return event.detail === 0 || (pressedAt !== null && pressedAt >= enabledAt);
  };
  const yes = (answer: () => void) => ({
    disabled: !armed,
    onClick: (event: React.MouseEvent) => {
      if (accepted(event)) answer();
    },
    onPointerDown: () => {
      downAt.current = performance.now();
    },
  });

  return (
    <section
      aria-label={sheet.kind === 'call' ? 'Allow this app to call a tool?' : 'Open this link?'}
      aria-modal="false"
      className="fy-mcp-app-sheet"
      data-mcp-app-armed={armed ? 'true' : 'false'}
      data-mcp-app-sheet={sheet.kind}
      onKeyDown={event => {
        if (event.key === 'Escape') deny();
      }}
      ref={root}
      role="alertdialog"
    >
      {sheet.kind === 'call' ? (
        <CallSheetBody appName={appName} refuse={refuse} sheet={sheet} yes={yes} />
      ) : (
        <>
          <p className="fy-mcp-app-sheet__ask">
            <strong>{appName}</strong> wants to open this link in a new tab:
          </p>
          <pre className="fy-mcp-app-sheet__args" data-mcp-app-link="">
            {sheet.url}
          </pre>
          <div className="fy-mcp-app-sheet__actions">
            <Button onClick={() => sheet.answer(false)} ref={refuse} type="button" variant="outline">
              Don’t open
            </Button>
            <Button data-mcp-app-open="" type="button" variant="outline" {...yes(() => sheet.answer(true))}>
              Open
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function CallSheetBody({
  appName,
  refuse,
  sheet,
  yes,
}: {
  readonly appName: string;
  readonly refuse: React.RefObject<HTMLButtonElement | null>;
  readonly sheet: Extract<McpAppSheet, { kind: 'call' }>;
  readonly yes: (answer: () => void) => {
    readonly disabled: boolean;
    readonly onClick: (event: React.MouseEvent) => void;
    readonly onPointerDown: () => void;
  };
}) {
  const shown = argumentsForReview(sheet.request.arguments);
  return (
    <>
      <p className="fy-mcp-app-sheet__ask">
        <strong>{appName}</strong> wants to run <code data-mcp-app-tool="">{escapeUnsafe(sheet.request.tool)}</code> on{' '}
        <code>{escapeUnsafe(sheet.request.server)}</code>.
      </p>
      <p className="fy-mcp-app-sheet__size" data-mcp-app-size="">
        Arguments: {shown.bytes.toLocaleString('en')} bytes, all shown
      </p>
      <pre className="fy-mcp-app-sheet__args" data-mcp-app-arguments="">
        {shown.text}
      </pre>
      <div className="fy-mcp-app-sheet__actions">
        <Button onClick={() => sheet.answer('deny')} ref={refuse} type="button" variant="outline">
          Deny
        </Button>
        <Button data-mcp-app-allow="once" type="button" variant="outline" {...yes(() => sheet.answer('once'))}>
          Allow once
        </Button>
        {sheet.canRemember ? (
          <Button data-mcp-app-allow="tool" type="button" variant="outline" {...yes(() => sheet.answer('tool'))}>
            Allow this tool until the ferret stops
          </Button>
        ) : null}
      </div>
    </>
  );
}
