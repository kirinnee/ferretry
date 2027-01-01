/**
 * The `conversation.modes` panel `ferret-work-mode`: the "Work" switch for one ferret, beside Agenda's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/work-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 * A first reading that failed says so and can be asked for again. What this device keeps of both reads stands at once (`useKeptRead`).
 */
import { ListChecks } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useKeptRead } from '@ferretry/app';
import { ActionButton } from '@ferretry/app/ui';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ModeReadingSchema, pressMode } from '@ferretry/plugin-conversation/contract';
import type { BoardRuntime } from './runtime.ts';

export function createWorkModePanel(runtime: BoardRuntime) {
  function WorkSwitch({ subject }: { readonly subject: string }) {
    const [line, setLine] = useState('');
    const mode = useKeptRead(
      runtime.client,
      async (from, call) =>
        ModeReadingSchema.parse(
          await from.call('GET /v1/ferrets/:ferretId/work-mode', { params: { ferretId: subject }, ...call }),
        ).enabled,
      [subject],
    );
    // A helper follows its lead and shows no switch of its own.
    const helper = useKeptRead(
      runtime.client,
      async (from, call) =>
        (
          await from.call<{ readonly parent?: string }>('GET /v1/ferrets/:ferretId', {
            params: { ferretId: subject },
            ...call,
          })
        ).parent !== undefined,
      [subject],
    );
    const { value: on, set: setOn } = mode;
    const failed = mode.error !== undefined;
    const flip = useCallback(
      (next: boolean): void => {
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
          if (enabled !== undefined) setOn(() => enabled);
          setLine(says);
        });
      },
      [subject, setOn],
    );
    // Nothing is drawn until it is known whether this ferret is a helper. Where that cannot be read the switch is drawn: the daemon refuses
    // what a helper may not do anyway.
    if (helper.value === true || (helper.value === undefined && helper.error === undefined)) return null;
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
          <ActionButton className="min-h-[44px]" onAction={mode.refresh}>
            Try again
          </ActionButton>
        ) : null}
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  }
  return function WorkModePanel({ subject }: PanelProps) {
    return subject === undefined ? null : <WorkSwitch subject={subject} />;
  };
}
