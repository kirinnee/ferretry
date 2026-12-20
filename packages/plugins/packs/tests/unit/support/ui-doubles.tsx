import { afterAll, mock } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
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
 * back when that suite's tests are done, so the next suite in the process finds the module as it ships.
 */
export const mockUi = (doubles: object = uiDoubles): void => {
  mock.module(UI_SEAM, () => doubles);
  afterAll(() => {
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
/** Every side-panel request the doubles were asked for, newest last. */
export const sidePanelRequests: { daemon?: string | undefined; ferret: string; panelId: string }[] = [];

export const uiDoubles = {
  Loading: ({ label }: { label?: string }): ReactNode => <p role="status">{label}</p>,
  BottomSheet: ({ open, ariaLabel, closeLabel, onClose, children }: Props): ReactNode =>
    open === true ? (
      <div aria-label={String(ariaLabel)} role="dialog">
        <button aria-label={String(closeLabel)} onClick={onClose as () => void} type="button" />
        {children}
      </div>
    ) : null,
  SegmentedChoice: ({ label, options, value, onChange }: Props): ReactNode => (
    <fieldset aria-label={String(label)} data-segmented="">
      {(options as readonly { value: string; label: ReactNode }[]).map(option => (
        <button
          aria-pressed={option.value === value}
          key={option.value}
          onClick={() => (onChange as (next: string) => void)(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  ),
  relativeTime: realUiModule.relativeTime,
  daemonOfClient: (): string => 'daemon-1',
  requestSidePanel: (request: { daemon?: string | undefined; ferret: string; panelId: string }): void => {
    sidePanelRequests.push(request);
  },
  shellClock: sharedClock,
  Badge: ({ tone, children, ...rest }: Props): ReactNode => (
    <span data-badge-tone={String(tone ?? 'neutral')} {...rest}>
      {children}
    </span>
  ),
  Button: ({ variant: _variant, children, ...rest }: Props): ReactNode => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
  RouteLink: ({ to, children, ...rest }: Props): ReactNode => (
    <a href={String(to)} {...rest}>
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
