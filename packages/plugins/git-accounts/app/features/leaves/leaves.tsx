/**
 * WHAT FERRETS MAY DO ON GITHUB WITHOUT ASKING RIGHT NOW ("For 1 hour", "For today"), one line each with "Take back": all of them on
 * Settings › ‹machine› › GitHub, and a ferret's own above its message box. Nothing stands: nothing is drawn.
 *
 * It is read when it opens and after the machine's asks changed (a yes is one), and a line goes by itself when its time is over. A read that fails
 * draws nothing and claims nothing: the question and the security log stay the record.
 */
import { cn, useAction, useRead, viewerClock } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { endpointsClient, type PanelProps, type PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useMemo, useState } from 'react';
import { GH_ROWS, GhLeaveEndpoints, type GhLeaveLine } from '../../../contract/index.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';

/** The shortest time between two reads the machine's changes ask for. */
const AGAIN_MS = 5_000;

type LeavesClient = GitAccountsClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** The viewer's own clock without its zone: the line has no room for it, and the time is hours away at the most. */
const hourOf = (until: string): string => viewerClock(Date.parse(until)).replace(/ \S+$/u, '');

export interface LeavesProps {
  readonly client: LeavesClient;
  /** Only this ferret's, as its own chat shows them. */
  readonly ferret?: string;
}

export function Leaves({ client, ferret }: LeavesProps) {
  const api = useMemo(() => endpointsClient(GhLeaveEndpoints, client), [client]);
  // Nobody asked for this read, so it never opens the passkey prompt.
  const read = useRead(call => api.leaves({ ...call, quiet: true }), [api], {
    // Given back by the ferret, or taken back on another device: the asks say nothing of that.
    every: value => (value?.leaves.length ? 60_000 : undefined),
  });
  const [now, setNow] = useState(() => Date.now());
  const [note, setNote] = useState<string | null>(null);
  const { refresh } = read;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = client.subscribe?.(AsksChangedV2, () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, AGAIN_MS);
    });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      stop?.();
    };
  }, [client, refresh]);

  const lines = (read.value?.leaves ?? []).filter(
    line => (ferret === undefined || line.ferret === ferret) && Date.parse(line.until) > now,
  );
  const next = lines.length === 0 ? undefined : Math.min(...lines.map(line => Date.parse(line.until)));
  useEffect(() => {
    if (next === undefined) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);

  const takeBack = useAction(async (line: GhLeaveLine) => {
    setNote(null);
    try {
      const answer = await api.takeBack({ params: { ask: line.ask } });
      read.set(() => answer);
    } catch (cause) {
      setNote(`Not taken back. ${explainFailure(cause)}`);
      await refresh();
    }
  });

  if (lines.length === 0 && note === null) return null;
  return (
    <section aria-label="Allowed for now on GitHub" className="flex flex-col gap-2" data-testid="gh-leaves">
      {ferret === undefined ? (
        <h4 className="m-0 text-cell font-semibold uppercase tracking-wide text-muted">Allowed for now</h4>
      ) : null}
      {lines.map(line => (
        <div
          className={cn(
            'flex items-center justify-between gap-x-3 gap-y-2 rounded-md border border-border px-3',
            ferret === undefined ? 'flex-wrap py-2' : 'py-1',
          )}
          data-gh-leave={line.ask}
          key={line.ask}
        >
          {ferret === undefined ? (
            <p className="m-0 min-w-0 flex-1 basis-48 text-cell leading-base text-muted">
              <span className="text-fg">
                {line.name ?? 'A ferret'}: {GH_ROWS[line.row].name}
              </span>{' '}
              in <span className="mono break-words">{line.repo}</span>, without asking, until{' '}
              {viewerClock(Date.parse(line.until))}
            </p>
          ) : (
            // One line in a chat: on a phone the repository goes without its owner, and a long one is cut, never the time. Two at once
            // say which row each is.
            <p className="m-0 flex min-w-0 flex-1 text-cell leading-base text-muted">
              <span className="min-w-0 truncate" title={`${GH_ROWS[line.row].name} in ${line.repo}`}>
                <span className="text-fg">{lines.length === 1 ? 'GitHub' : GH_ROWS[line.row].name} allowed</span> in{' '}
                <span className="max-sm:hidden">{line.repo.replace(/[^/]*$/u, '')}</span>
                {line.repo.replace(/^.*\//u, '')}
              </span>
              <span className="shrink-0 whitespace-pre"> until {hourOf(line.until)}</span>
            </p>
          )}
          <Button
            aria-label={`Take back: ${GH_ROWS[line.row].name} in ${line.repo}`}
            disabled={takeBack.busy}
            onClick={() => void takeBack.run(line)}
            size="sm"
            type="button"
            variant={ferret === undefined ? 'secondary' : 'quiet'}
          >
            Take back
          </Button>
        </div>
      ))}
      {note === null ? null : (
        <p className="m-0 text-cell text-err" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

export const createLeavesPanel = (client: LeavesClient) =>
  function GhLeavesPanel({ subject, item }: PanelProps & { readonly item?: unknown }) {
    // On an item's page the box answers that item: what stands allowed is no part of its question.
    return typeof subject === 'string' && item === undefined ? <Leaves client={client} ferret={subject} /> : null;
  };
