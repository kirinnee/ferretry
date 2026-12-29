/**
 * The `conversation.modes` panel `ferret-work-mode`: the "Work" switch for one ferret, beside Agenda's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/work-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 * A first reading that failed says so and can be asked for again.
 */
import { ListChecks } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ActionButton } from '@ferretry/app/ui';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ModeReadingSchema, pressMode } from '@ferretry/plugin-conversation/contract';
import type { BoardRuntime } from './runtime.ts';

export function createWorkModePanel(runtime: BoardRuntime) {
  return function WorkModePanel({ subject }: PanelProps) {
    const [on, setOn] = useState<boolean | undefined>(undefined);
    const [line, setLine] = useState('');
    // A helper follows its lead and shows no switch of its own.
    const [helper, setHelper] = useState<boolean | undefined>(undefined);
    useEffect(() => {
      if (subject === undefined) return;
      runtime
        .ferrets()
        .then(rows => setHelper(rows.find(row => row.id === subject)?.parent !== undefined))
        // The list failed: a helper is not known, so the switch is drawn (the daemon refuses what a helper may not do anyway).
        .catch(() => setHelper(false));
    }, [subject]);
    const [failed, setFailed] = useState(false);
    const look = useCallback(async () => {
      if (subject === undefined) return;
      await runtime.client
        .call('GET /v1/ferrets/:ferretId/work-mode', { params: { ferretId: subject } })
        .then(read => setOn(ModeReadingSchema.parse(read).enabled))
        .catch(() => setFailed(true));
    }, [subject]);
    useEffect(() => {
      setFailed(false);
      void look();
    }, [look]);
    const flip = useCallback(
      (next: boolean): void => {
        if (subject === undefined) return;
        const params = { ferretId: subject };
        void pressMode('Work', next, {
          write: () =>
            runtime.client.call('PATCH /v1/ferrets/:ferretId/work-mode', {
              params,
              body: { enabled: next },
              headers: { 'x-fy-request-id': crypto.randomUUID() },
            }),
          read: () => runtime.client.call('GET /v1/ferrets/:ferretId/work-mode', { params }),
        }).then(({ enabled, says }) => {
          if (enabled !== undefined) setOn(enabled);
          setLine(says);
        });
      },
      [subject],
    );
    // Nothing is drawn until it is known whether this ferret is a helper (a helper follows its lead and shows no switch).
    if (subject === undefined || helper !== false) return null;
    return (
      <div data-session-action-item="work">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui">
          <input
            type="checkbox"
            role="switch"
            aria-checked={on === true}
            checked={on === true}
            disabled={on === undefined}
            onChange={event => flip(event.target.checked)}
          />
          <ListChecks className="shrink-0" size={15} aria-hidden="true" />
          Work
          <span className="text-meta text-muted">
            {on === undefined ? (failed ? 'Could not read it' : '') : on ? 'On' : 'Off'}
          </span>
        </label>
        {on === undefined && failed ? (
          <ActionButton className="min-h-[44px]" onAction={look}>
            Try again
          </ActionButton>
        ) : null}
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  };
}
