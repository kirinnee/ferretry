/**
 * The `conversation.modes` panel `ferret-work-mode`: the "Work" switch for one ferret, beside Agenda's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/work-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 */
import { ListChecks } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ModePatchResultSchema, ModeReadingSchema } from '@ferretry/plugin-conversation/contract';
import type { BoardRuntime } from './runtime.ts';

const why = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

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
    useEffect(() => {
      if (subject === undefined) return;
      runtime.client
        .call('GET /v1/ferrets/:ferretId/work-mode', { params: { ferretId: subject } })
        .then(read => setOn(ModeReadingSchema.parse(read).enabled))
        .catch(() => undefined);
    }, [subject]);
    const flip = useCallback(
      (next: boolean): void => {
        if (subject === undefined) return;
        runtime.client
          .call('PATCH /v1/ferrets/:ferretId/work-mode', {
            params: { ferretId: subject },
            body: { enabled: next },
            headers: { 'x-fy-request-id': crypto.randomUUID() },
          })
          .then(answer => {
            const result = ModePatchResultSchema.parse(answer);
            setOn(result.enabled);
            setLine(result.note);
          })
          .catch((reason: unknown) => setLine(`Work was not switched: ${why(reason)}`));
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
          <span className="text-meta text-muted">{on === undefined ? '' : on ? 'On' : 'Off'}</span>
        </label>
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  };
}
