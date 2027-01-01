/**
 * The `conversation.modes` panel `ferret-topics-mode`: the "Topics" switch for one ferret, beside Agenda's and Work's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/topics-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 * A helper follows its lead and shows no switch. A first reading that failed says so and can be asked for again. What this device keeps of both
 * reads stands at once (`useKeptRead`).
 */
import { useCallback, useState } from 'react';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { ActionButton, TopicMark, useKeptRead } from '../shell.ts';
import { ModeReadingSchema, pressMode } from '@ferretry/plugin-conversation/contract';

export function createTopicsModePanel(client: PluginClient) {
  function TopicsSwitch({ subject }: { readonly subject: string }) {
    const [line, setLine] = useState('');
    const mode = useKeptRead(
      client,
      async (from, call) =>
        ModeReadingSchema.parse(
          await from.call('GET /v1/ferrets/:ferretId/topics-mode', { params: { ferretId: subject }, ...call }),
        ).enabled,
      [subject],
    );
    const helper = useKeptRead(
      client,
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
        void pressMode('Topics', next, {
          write: () =>
            client.call('PATCH /v1/ferrets/:ferretId/topics-mode', {
              params,
              body: { enabled: next },
              headers: { 'x-fy-request-id': crypto.randomUUID() },
            }),
          read: () => client.call('GET /v1/ferrets/:ferretId/topics-mode', { params }),
        }).then(({ enabled, says }) => {
          if (enabled !== undefined) setOn(() => enabled);
          setLine(says);
        });
      },
      [subject, setOn],
    );
    // Nothing is drawn until it is known whether this ferret is a helper; where that cannot be read the switch is drawn, and the daemon judges.
    if (helper.value === true || (helper.value === undefined && helper.error === undefined)) return null;
    return (
      <div data-session-action-item="topics">
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui">
          <input
            type="checkbox"
            role="switch"
            aria-checked={on === true}
            checked={on === true}
            disabled={on === undefined}
            onChange={event => flip(event.target.checked)}
          />
          <TopicMark size={14} />
          Topics
          <span className="text-meta text-muted">
            {on === undefined ? (failed ? 'Could not read it' : '') : on ? 'On' : 'Off'}
          </span>
        </label>
        {on === undefined && failed ? (
          <ActionButton className="min-h-[44px]" onAction={mode.refresh}>
            Try again
          </ActionButton>
        ) : null}
        <p className="px-2 text-meta text-muted">Off also means it asks you before it merges.</p>
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  }
  return function TopicsModePanel({ subject }: PanelProps) {
    return subject === undefined ? null : <TopicsSwitch subject={subject} />;
  };
}
