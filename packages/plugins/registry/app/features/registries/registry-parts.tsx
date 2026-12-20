/**
 * Small pieces the registry sheets and the Registries panel share: the sheet frame, the Sharing-off
 * explanation and one failure line. Plain words, one idea per line.
 */

import { CircleAlert, Lock } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { readThisDeviceId } from '../../lib/this-device.ts';
import { BottomSheet } from '@ferretry/app/ui';
import { Button } from '@ferretry/app/ui';
import type { RegistryClientFactory } from './registries-api.ts';
import { MarkedText } from './registry-review-view.tsx';
import { SHARING_OFF_LINES, SHARING_OFF_TITLE, sharingGrantCommand } from './registries-model.ts';

/** A titled bottom sheet whose body scrolls. */
export function RegistrySheet({
  name,
  title,
  subtitle,
  closeLabel,
  onClose,
  children,
  touchControls = false,
  footer,
}: {
  readonly name: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly touchControls?: boolean;
  readonly footer?: ReactNode;
}) {
  const titleId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const hasFooter = footer !== undefined;
  useEffect(() => {
    const body = bodyRef.current;
    const foot = footerRef.current;
    if (body === null) return;
    if (!hasFooter || foot === null) {
      body.style.scrollPaddingBottom = '';
      return;
    }
    const measure = (): void => {
      body.style.scrollPaddingBottom = `${foot.getBoundingClientRect().height}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(foot);
    return () => observer.disconnect();
  }, [hasFooter]);
  return (
    <BottomSheet
      id={`registry-${name}-${titleId.replace(/:/gu, '')}`}
      open
      onClose={onClose}
      labelledBy={titleId}
      closeLabel={closeLabel}
      maxHeight="min(92dvh, calc(var(--app-h, 100dvh) - var(--gap-sm)))"
      panelClassName={`mx-auto max-w-[720px]${touchControls ? ' [&_button]:min-h-11 [&_button]:min-w-11 [&_summary]:min-h-11' : ''}`}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-registry-sheet={name}>
        <div className="flex min-w-0 shrink-0 flex-col gap-0.5 px-panel pb-xs pt-panel">
          <h3 id={titleId} className="m-0 break-words text-row font-semibold text-fg">
            {title}
          </h3>
          {subtitle === undefined ? null : <p className="m-0 break-words text-meta text-muted">{subtitle}</p>}
        </div>
        <div
          ref={bodyRef}
          data-registry-sheet-body={name}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-sm overflow-y-auto border-t border-border-soft p-panel"
          onFocusCapture={event => {
            if (!hasFooter) return;
            const target = event.target;
            requestAnimationFrame(() => {
              if (target.isConnected) target.scrollIntoView({ block: 'nearest' });
            });
          }}
        >
          {children}
        </div>
        {footer === undefined ? null : (
          <footer
            ref={footerRef}
            className="shrink-0 border-t border-border-soft bg-surface p-panel pb-[max(var(--gap-sm),var(--safe-bottom,0px))]"
            data-registry-sheet-footer={name}
          >
            {footer}
          </footer>
        )}
      </div>
    </BottomSheet>
  );
}

/** Says Sharing is off for this device, and the one command that turns it on, with this device's own id. */
export function SharingOffPanel({
  connection,
  createClient: injected,
}: {
  readonly connection?: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const [deviceId, setDeviceId] = useState<string | null>(null);

  useEffect(() => {
    if (connection === undefined) return;
    let live = true;
    void createClient(connection)
      .then(async client => await readThisDeviceId(client))
      .then(view => {
        if (live) setDeviceId(view);
      })
      .catch(() => {
        if (live) setDeviceId(null);
      });
    return () => {
      live = false;
    };
  }, [connection, createClient]);

  return (
    <section
      className="flex min-w-0 flex-col gap-xs rounded-panel border border-warn-border bg-warn-bg p-panel py-2 text-warn"
      role="status"
      data-sharing-off=""
    >
      <h4 className="m-0 flex items-center gap-2 text-cell font-semibold">
        <Lock size={16} aria-hidden="true" />
        {SHARING_OFF_TITLE}
      </h4>
      {SHARING_OFF_LINES.map(line => (
        <p key={line} className="m-0 text-cell">
          {line}
        </p>
      ))}
      <code className="block break-all rounded-control bg-surface-2 p-xs font-mono text-2xs text-fg">
        {sharingGrantCommand(deviceId)}
      </code>
    </section>
  );
}

/** One failure, in words, with an icon. `again` adds the button that reads the source again. */
export function FailureLine({
  sentence,
  again,
  onAgain,
  againLabel = 'Preview again',
}: {
  readonly sentence: string;
  readonly again?: boolean;
  readonly onAgain?: () => void;
  readonly againLabel?: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-col items-start gap-xs rounded-panel border border-err-border bg-err-bg p-panel py-2 text-err"
      role="alert"
      data-registry-failure=""
    >
      <p className="m-0 flex items-start gap-2 break-words text-cell">
        <CircleAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>
          <MarkedText text={sentence} />
        </span>
      </p>
      {again === true && onAgain !== undefined ? (
        <Button type="button" size="sm" onClick={onAgain} data-registry-preview-again="">
          {againLabel}
        </Button>
      ) : null}
    </div>
  );
}
