/**
 * "COPY SETTINGS TO…" (Projects design, "Same project elsewhere"): pick a machine, read what would go, send it.
 *
 * Sending changes nothing on the other machine: it holds the files until its owner reads the changes and confirms. A file that
 * may hold a credential is left out and says so, the GitHub account is never copied, and the sheet says both before the send.
 */
import { Dialog, Loading, Spinner } from '@ferretry/app/ui';
import { Check, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { reasonOf } from '../../lib/client.ts';
import {
  ACCOUNT_NOT_COPIED,
  canReceive,
  cannotReceiveWhy,
  COLLECTION_LABELS,
  type CopyPlan,
  HELD_THERE,
  planCopy,
} from '../../lib/settings-copy.ts';
import { readCopyFiles, sendCopy } from '../../lib/settings-copy-api.ts';
import type { CopyEnd } from './copy-ends.ts';

export interface CopySettingsDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly source: CopyEnd;
  readonly targets: readonly CopyEnd[];
}

type Reading = { readonly phase: 'reading' } | { readonly phase: 'ready'; readonly plan: CopyPlan };
type Sending =
  | { readonly phase: 'idle' }
  | { readonly phase: 'sending' }
  | { readonly phase: 'sent'; readonly machine: string }
  | { readonly phase: 'failed'; readonly message: string };

export const UNLOCK_DISMISSED = 'The unlock was not completed, so nothing was sent.';

export function CopySettingsDialog({ open, onClose, source, targets }: CopySettingsDialogProps) {
  const eligible = targets.filter(end => canReceive(end.chip));
  const [chosen, setChosen] = useState<string | null>(
    eligible.length === 1 ? (eligible[0]?.chip.daemon ?? null) : null,
  );
  const [reading, setReading] = useState<Reading>({ phase: 'reading' });
  const [sending, setSending] = useState<Sending>({ phase: 'idle' });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setReading({ phase: 'reading' });
    setSending({ phase: 'idle' });
    void readCopyFiles(source.client, source.chip.project.id)
      .then(files => {
        if (alive) setReading({ phase: 'ready', plan: planCopy(files) });
      })
      .catch(() => {
        if (alive)
          setReading({
            phase: 'ready',
            plan: planCopy([
              { collection: 'projects', exists: false, text: '', issues: 0, failed: true },
              { collection: 'loop-projects', exists: false, text: '', issues: 0, failed: true },
            ]),
          });
      });
    return () => {
      alive = false;
    };
  }, [open, source.client, source.chip.project.id]);

  const target = eligible.find(end => end.chip.daemon === chosen);
  const plan = reading.phase === 'ready' ? reading.plan : undefined;
  const sendable = target !== undefined && plan !== undefined && plan.send.length > 0 && sending.phase !== 'sending';

  const send = async (): Promise<void> => {
    if (target === undefined || plan === undefined) return;
    setSending({ phase: 'sending' });
    try {
      const held = await target.press(() =>
        sendCopy(target.client, target.chip.project.id, source.chip.machine, plan.send),
      );
      setSending(
        held === undefined
          ? { phase: 'failed', message: UNLOCK_DISMISSED }
          : { phase: 'sent', machine: target.chip.machine },
      );
    } catch (cause) {
      setSending({ phase: 'failed', message: reasonOf(cause) });
    }
  };

  const sent = sending.phase === 'sent';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Copy settings to…"
      width="560px"
      footer={
        <>
          <button className="kt-btn" type="button" onClick={onClose} data-copy-settings-close="">
            {sent ? 'Close' : 'Cancel'}
          </button>
          {sent ? null : (
            <button
              className="kt-btn kt-btn--primary"
              type="button"
              disabled={!sendable}
              onClick={() => void send()}
              data-copy-settings-send=""
            >
              {sending.phase === 'sending' && <Spinner />}
              {sending.phase === 'sending' ? 'Sending…' : 'Send for review'}
            </button>
          )}
        </>
      }
    >
      <div className="grid min-w-0 gap-panel" data-copy-settings-sheet="">
        {sent ? (
          <p className="m-0 flex items-start gap-xs text-ui text-ok" role="status" data-copy-settings-sent="">
            <Check className="mt-0.5 shrink-0" size={16} aria-hidden="true" />
            Sent to {sending.machine}. It waits there for you to confirm.
          </p>
        ) : (
          <>
            <fieldset className="m-0 grid min-w-0 gap-xs border-0 p-0" data-copy-settings-targets="">
              <legend className="mb-xs text-meta text-muted">Send {source.chip.project.name} settings to</legend>
              {targets.map(end => {
                const ok = canReceive(end.chip);
                return (
                  <label
                    key={end.chip.daemon}
                    className="flex min-h-control items-center gap-sm rounded-control border border-border px-sm text-ui"
                    data-copy-settings-target={end.chip.machine}
                    data-disabled={ok ? undefined : 'true'}
                  >
                    <input
                      type="radio"
                      name="copy-settings-target"
                      disabled={!ok}
                      checked={chosen === end.chip.daemon}
                      onChange={() => setChosen(end.chip.daemon)}
                    />
                    <span className="min-w-0 flex-1 truncate">{end.chip.machine}</span>
                    {ok ? null : <span className="text-meta text-muted">{cannotReceiveWhy(end.chip)}</span>}
                  </label>
                );
              })}
            </fieldset>
            {reading.phase === 'reading' ? (
              <Loading kind="page" compact label="Reading this project’s settings…" />
            ) : (
              <WhatGoes plan={reading.plan} />
            )}
            <p className="m-0 text-meta leading-base text-muted">{ACCOUNT_NOT_COPIED}</p>
            <p className="m-0 text-meta leading-base text-muted">{HELD_THERE}</p>
            {sending.phase === 'failed' ? (
              <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-copy-settings-error="">
                <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                {sending.message}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

function WhatGoes({ plan }: { readonly plan: CopyPlan }) {
  if (plan.send.length === 0 && plan.leftOut.length === 0)
    return (
      <p className="m-0 text-ui text-muted" data-copy-settings-empty="">
        This project has no settings of its own to copy yet.
      </p>
    );
  return (
    <div className="grid min-w-0 gap-xs" data-copy-settings-plan="">
      {plan.send.length > 0 ? (
        <>
          <h3 className="m-0 text-meta font-semibold text-muted">Goes</h3>
          <ul className="m-0 grid list-none gap-xs p-0">
            {plan.send.map(file => (
              <li key={file.collection} className="text-ui" data-copy-settings-file={file.collection}>
                {COLLECTION_LABELS[file.collection]}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {plan.leftOut.length > 0 ? (
        <>
          <h3 className="m-0 text-meta font-semibold text-muted">Left out</h3>
          <ul className="m-0 grid list-none gap-xs p-0">
            {plan.leftOut.map(file => (
              <li key={file.collection} className="text-ui text-warn" data-copy-settings-left-out={file.collection}>
                {COLLECTION_LABELS[file.collection]}: {file.reason}.
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
