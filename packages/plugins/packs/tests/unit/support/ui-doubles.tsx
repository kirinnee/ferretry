import { afterAll, mock } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { MouseEvent, ReactNode } from 'react';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { editConfigText, readConfigText } from '@ferretry/std/yaml';
import type { ConfigFiles } from '../../../app/lib/pack-config.ts';
import * as realUiModule from '../../../app/ui.ts';
import { clockAt } from './timers.ts';
import type { ShellClock } from '../../../app/ui.ts';

/**
 * What the app shell will offer a plugin half (`app/ui.ts`, PENDING.md), as the smallest honest stand-ins: the
 * same element names and data attributes the real primitives render, so a test reads the half's own markup.
 * A suite installs them with `mock.module('<path to app/ui.ts>', () => uiDoubles)` before importing the component.
 */
type Props = Record<string, unknown> & { readonly children?: ReactNode };

/**
 * What `app/ui.ts` really exports, copied the moment this support file first loads. `mock.module` replaces a module for
 * the whole bun process (the unit tier runs every package's files in one), so the real exports are gone once ANY suite
 * has installed its doubles; a suite that reads the real seam afterwards (the parity suite) would be handed the
 * doubles. Every suite that mocks the seam goes through {@link mockUi}, which imports this file before it mocks
 * anything, so the copy is always the real one.
 */
const realUi: object = { ...realUiModule };
const UI_SEAM = fileURLToPath(new URL('../../../app/ui.ts', import.meta.url));

/**
 * Installs `doubles` in place of the app shell's seam (`app/ui.ts`) for the calling suite, and puts the real seam
 * back when that suite's tests are done, so the next suite in the process finds the module as it ships. The same for the
 * browser's `IntersectionObserver` ({@link setOnScreen}): left behind, it told every later suite that all is in sight.
 */
export const mockUi = (doubles: object = uiDoubles): void => {
  mock.module(UI_SEAM, () => doubles);
  const restoreObserver = rememberOwn(globalThis, 'IntersectionObserver');
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersectionObserver;
  afterAll(() => {
    restoreObserver();
    mock.module(UI_SEAM, () => realUi);
  });
};

/** The clock every double reads: a test swaps `impl` for a steered one to run a long press without waiting. */
export const testClock: { impl: ShellClock } = { impl: clockAt(Date.now()) };
const sharedClock: ShellClock = {
  now: () => testClock.impl.now(),
  after: (ms, run) => testClock.impl.after(ms, run),
  every: (ms, run) => testClock.impl.every(ms, run),
};
/** Whether the doubles say the page is visible. */
export const pageVisible = { value: true };
/**
 * What the browser's IntersectionObserver tells a panel about being on screen. The unit DOM has none that ever answers, so every
 * suite that draws a panel gets this one ({@link mockUi}): it says "on screen" the moment something is watched, and a test moves it with
 * {@link setOnScreen} to prove a hidden panel does no work.
 */
const watchers = new Set<{ readonly callback: (entries: { isIntersecting: boolean }[]) => void }>();
let onScreenNow = true;
export const setOnScreen = (value: boolean): void => {
  onScreenNow = value;
  for (const watcher of watchers) watcher.callback([{ isIntersecting: value }]);
};
export const resetOnScreen = (): void => {
  onScreenNow = true;
  pageVisible.value = true;
};
class FakeIntersectionObserver {
  private readonly self: { readonly callback: (entries: { isIntersecting: boolean }[]) => void };
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.self = { callback };
  }
  observe(): void {
    watchers.add(this.self);
    this.self.callback([{ isIntersecting: onScreenNow }]);
  }
  disconnect(): void {
    watchers.delete(this.self);
  }
}

/** Every side-panel request the doubles were asked for, newest last. */
export const sidePanelRequests: { daemon?: string | undefined; ferret: string; panelId: string }[] = [];

interface SelectDoubleProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly disabled?: boolean | undefined;
}

/** The last call of useBackDismiss: a test says "the back gesture" by calling its `dismiss` while it is `active`. */
export const backGesture: { active: boolean; dismiss: () => void } = { active: false, dismiss: () => {} };

export const uiDoubles = {
  pageLines: realUiModule.pageLines,
  useBackDismiss: (active: boolean, dismiss: () => void): void => {
    backGesture.active = active;
    backGesture.dismiss = dismiss;
  },
  Loading: ({ label }: { label?: string }): ReactNode => <p role="status">{label}</p>,
  BottomSheet: ({ open, ariaLabel, closeLabel, onClose, children }: Props): ReactNode =>
    open === true ? (
      <div aria-label={String(ariaLabel)} role="dialog">
        <button aria-label={String(closeLabel)} onClick={onClose as () => void} type="button" />
        {children}
      </div>
    ) : null,
  /** The app's select box, as a plain select with the same label: the unit DOM has no popover to open. */
  SelectBox: ({ label, value, onChange, options, disabled }: SelectDoubleProps): ReactNode => (
    <select aria-label={label} disabled={disabled} onChange={event => onChange(event.target.value)} value={value}>
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
  relativeTime: realUiModule.relativeTime,
  /** The machine a client talks to: a test names it on the client (`daemon`); a bare one is the first machine. */
  daemonOfClient: (client?: { daemon?: string }): string => client?.daemon ?? 'daemon-1',
  // The shell's own hooks, as they ship: a suite supplies the route table through `ScreenHrefProvider` and `RouterProvider`.
  useScreenHref: realUiModule.useScreenHref,
  /** Whether the page is visible: a test flips it to prove a hidden page reads nothing. */
  useDocumentVisible: (): boolean => pageVisible.value,
  useOptionalRouter: realUiModule.useOptionalRouter,
  useAskBeforeLeaving: realUiModule.useAskBeforeLeaving,
  requestSidePanel: (request: { daemon?: string | undefined; ferret: string; panelId: string }): void => {
    sidePanelRequests.push(request);
  },
  shellClock: sharedClock,
  Badge: ({ tone, children, ...rest }: Props): ReactNode => (
    <span data-badge-tone={String(tone ?? 'neutral')} {...rest}>
      {children}
    </span>
  ),
  /** As it ships: that it stays, works and takes no second press is what a suite looks at. */
  ActionButton: realUiModule.ActionButton,
  Button: ({ variant: _variant, children, ...rest }: Props): ReactNode => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  // As the real one: a plain primary click asks the host to navigate; a modified or non-primary click is left to the browser.
  RouteLink: ({ to, onNavigate, onClick, children, ...rest }: Props): ReactNode => (
    <a
      href={String(to)}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        (onNavigate as ((to: string) => void) | undefined)?.(String(to));
        (onClick as ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined)?.(event);
      }}
      {...rest}
    >
      {children}
    </a>
  ),
  Markdown: ({ text, className }: { text: string; className?: string }): ReactNode => (
    <div className={className}>
      {text
        .split(/(\*\*[^*]+\*\*)/u)
        .map(part => (part.startsWith('**') ? <strong key={part}>{part.slice(2, -2)}</strong> : part))}
    </div>
  ),
  PeerName: ({ peer }: { peer: { name: string; ferretId: string } }): ReactNode => (
    <a className="fy-peer-name" href={`/ferret/${peer.ferretId}`}>
      {peer.name}
    </a>
  ),
  MessageFooter: (): ReactNode => <span className="fy-message-footer" />,
  ToolGroup: (): ReactNode => <pre />,
  useReferenceSurface: () => ({}),
  cn: (...parts: readonly unknown[]): string => parts.filter(part => typeof part === 'string' && part !== '').join(' '),
  useShellClock: () => sharedClock,
  useConfigFiles: (): ConfigFiles => ({
    text: {
      read: text => {
        const read = readConfigText(text);
        return read.ok ? { ok: true, value: read.read.value } : { ok: false };
      },
      edit: editConfigText,
    },
    read: async () => ({ text: '', etag: 'e1' }),
    write: async () => ({ outcome: 'applied' }),
  }),
};
