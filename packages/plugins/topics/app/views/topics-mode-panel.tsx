/**
 * The `conversation.modes` panel `ferret-topics-mode`: the "Topics" switch for one ferret, beside Agenda's and Work's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/topics-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 * A helper follows its lead and shows no switch. A first reading that failed says so and can be asked for again.
 */
import { useCallback, useEffect, useState } from 'react';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { ActionButton, TopicMark } from '../shell.ts';
import { ModeReadingSchema, pressMode } from '@ferretry/plugin-conversation/contract';

export function createTopicsModePanel(client: PluginClient) {
  return function TopicsModePanel({ subject }: PanelProps) {
    const [on, setOn] = useState<boolean | undefined>(undefined);
    const [line, setLine] = useState('');
    const [helper, setHelper] = useState<boolean | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const look = useCallback(async () => {
      if (subject === undefined) return;
      await client
        .call('GET /v1/ferrets/:ferretId/topics-mode', { params: { ferretId: subject } })
        .then(read => setOn(ModeReadingSchema.parse(read).enabled))
        .catch(() => setFailed(true));
    }, [subject]);
    useEffect(() => {
      setFailed(false);
      void look();
    }, [look]);
    useEffect(() => {
      if (subject === undefined) return;
      (client.call as (key: string) => Promise<unknown>)('GET /v1/ferrets')
        .then(rows => {
          const list = (Array.isArray(rows) ? rows : ((rows as { ferrets?: unknown[] }).ferrets ?? [])) as {
            id: string;
            parent?: string;
          }[];
          setHelper(list.find(row => row.id === subject)?.parent !== undefined);
        })
        .catch(() => setHelper(false));
    }, [subject]);
    const flip = useCallback(
      (next: boolean): void => {
        if (subject === undefined) return;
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
          if (enabled !== undefined) setOn(enabled);
          setLine(says);
        });
      },
      [subject],
    );
    // Nothing is drawn until it is known whether this ferret is a helper.
    if (subject === undefined || helper !== false) return null;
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
          <ActionButton className="min-h-[44px]" onAction={look}>
            Try again
          </ActionButton>
        ) : null}
        <p className="px-2 text-meta text-muted">Off also means it asks you before it merges.</p>
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  };
}
