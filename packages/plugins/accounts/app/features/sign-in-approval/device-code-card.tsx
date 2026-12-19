/**
 * The device-code card (W3-2): the service, the account, who asked, the code in large type and the address as plain text, so
 * the owner compares it and approves on their phone. EVERY terminal code is amber and there is NO open button: nothing read from a
 * pane can be tied to a source a ferret does not control. Every word is `deviceCodeCardModel`'s, built from the daemon's request.
 */
import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { DeviceCode } from '../../../contract/routes/index.ts';
import { DEVICE_CODE_DISMISS_WORDS, deviceCodeCardModel } from '../../lib/device-code-card.ts';
import { TriangleAlert } from '../../shell.tsx';

export interface DeviceCodeCardProps {
  readonly request: DeviceCode;
  readonly now?: number;
  /** Sends "Not me — stop". Rejects with why. */
  readonly onDismiss: () => Promise<void>;
}

export function DeviceCodeCard({ request, now, onDismiss }: DeviceCodeCardProps) {
  const model = deviceCodeCardModel(request, now);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const dismiss = async (): Promise<void> => {
    if (sending) return;
    setSending(true);
    setFailure(null);
    try {
      await onDismiss();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-device-code={request.id}
      data-device-code-state={request.state}
      data-device-code-amber={request.amber}
    >
      <div className="flex items-center gap-2 text-ui font-medium text-fg" data-device-code-title="">
        <TriangleAlert size={16} className="text-warn" aria-hidden="true" />
        {model.title}
      </div>
      <p className="m-0 min-w-0 break-words text-ui text-fg" data-device-code-who="">
        {model.who}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-device-code-what="">
        {model.what}
      </p>
      <p className="m-0 min-w-0 break-all text-cell text-fg mono select-all" data-device-code-address="">
        {model.address}
      </p>
      <p className="m-0 text-meta text-faint">{model.asked}</p>
      <div className="flex flex-col gap-1 rounded-panel border border-warn-border bg-warn-bg p-4 text-center">
        <span
          aria-label={`Code ${model.code}`}
          role="img"
          className="mono break-all text-[40px] font-semibold leading-none tracking-wider text-fg"
          data-device-code-value=""
        >
          {model.code}
        </span>
      </div>
      {model.warning === undefined ? null : (
        <p
          className="m-0 flex items-start gap-1.5 text-meta font-medium text-warn"
          data-device-code-warning=""
          role="alert"
        >
          <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          {model.warning}
        </p>
      )}
      {model.settled === undefined ? null : (
        <p className="m-0 text-ui text-muted" data-device-code-settled="" role="status">
          {model.settled}
        </p>
      )}
      {failure === null ? null : (
        <p className="m-0 text-ui text-err" data-device-code-failure="" role="alert">
          {failure}
        </p>
      )}
      {model.canDismiss ? (
        <div className="flex justify-end">
          <Button
            busy={sending}
            busyLabel="Stopping…"
            className="min-h-[44px]"
            data-device-code-dismiss=""
            onClick={() => void dismiss()}
            type="button"
          >
            {DEVICE_CODE_DISMISS_WORDS}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
