/**
 * The `conversation.modes` panel `ferret-topics-mode`: the "Topics" switch for one ferret, beside Agenda's and Work's. Read and set through
 * `GET|PATCH /v1/ferrets/:ferretId/topics-mode`; the daemon decides who may set it and its sentence ("from your next message on") is the line under it.
 * A helper follows its lead and shows no switch.
 */
import { useCallback, useEffect, useState } from 'react';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { TopicMark } from '../shell.ts';
import { ModePatchResultSchema, ModeReadingSchema } from '@ferretry/plugin-conversation/contract';

const why = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export function createTopicsModePanel(client: PluginClient) {
  return function TopicsModePanel({ subject }: PanelProps) {
    const [on, setOn] = useState<boolean | undefined>(undefined);
    const [line, setLine] = useState('');
    const [helper, setHelper] = useState<boolean | undefined>(undefined);
    useEffect(() => {
      if (subject === undefined) return;
      client
        .call('GET /v1/ferrets/:ferretId/topics-mode', { params: { ferretId: subject } })
        .then(read => setOn(ModeReadingSchema.parse(read).enabled))
        .catch(() => undefined);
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
        client
          .call('PATCH /v1/ferrets/:ferretId/topics-mode', {
            params: { ferretId: subject },
            body: { enabled: next },
            headers: { 'x-fy-request-id': crypto.randomUUID() },
          })
          .then(answer => {
            const result = ModePatchResultSchema.parse(answer);
            setOn(result.enabled);
            setLine(result.note);
          })
          .catch((reason: unknown) => setLine(`Topics was not switched: ${why(reason)}`));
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
          <span className="text-meta text-muted">{on === undefined ? '' : on ? 'On' : 'Off'}</span>
        </label>
        <p className="px-2 text-meta text-muted">Off also means it asks you before it merges.</p>
        {line === '' ? null : <p className="px-2 pb-1 text-meta text-muted">{line}</p>}
      </div>
    );
  };
}
