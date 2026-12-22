import { type AppComponent, type PanelProps, endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useState } from 'react';
import { type PackRow, PacksEndpoints } from '../../contract/index.ts';
import { HelpersPack } from '../components/helpers.tsx';
import { type PacksClient, refusalSentence } from '../lib/client.ts';
import { helpersOf } from '../lib/helper-state.ts';
import { useFerretLink } from '../lib/ferret-link.ts';
import { daemonOfClient, Loading, useShellClock } from '../ui.ts';

/** How often the lead's table is read again while the panel is open, in milliseconds. */
const REFRESH_MS = 5_000;

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly rows: readonly PackRow[] }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * The panel beside a ferret (`ferret.side`): the helpers it started (its Pack mode switch is in its Modes menu, `pack-mode-panel.tsx`) — the active ones as a
 * list, the finished ones behind "Show finished (n)". The rows are the daemon's pack table for this ferret
 * (`GET /v1/ferrets/:ferretId/pack`), read again every few seconds, so a card or a list never keeps a copy.
 */
export const createPanel = (client: PacksClient): AppComponent<PanelProps> => {
  const api = endpointsClient(PacksEndpoints, client);
  return function HelpersPanel({ subject }: PanelProps) {
    const clock = useShellClock();
    const link = useFerretLink(daemonOfClient(client));
    const [read, setRead] = useState<Read>({ kind: 'loading' });
    const load = useCallback(async (): Promise<Read> => {
      if (subject === undefined) return { kind: 'ready', rows: [] };
      try {
        const table = await api.table({ params: { ferretId: subject } });
        return { kind: 'ready', rows: helpersOf(subject, table.rows) };
      } catch (cause) {
        return { kind: 'failed', message: refusalSentence(cause) };
      }
    }, [subject]);
    useEffect(() => {
      let live = true;
      const tick = (): void => {
        void load().then(next => {
          if (live) setRead(next);
        });
      };
      tick();
      const stop = clock.every(REFRESH_MS, tick);
      return () => {
        live = false;
        stop();
      };
    }, [load, clock]);
    if (subject === undefined) return null;
    return (
      <section aria-label="Helpers" data-panel="helpers">
        {read.kind === 'loading' ? <Loading kind="panel" label="Reading helpers…" /> : null}
        {read.kind === 'failed' ? <p role="alert">{read.message}</p> : null}
        {read.kind === 'ready' ? (
          <HelpersPack
            hrefOf={link.hrefOf}
            onOpenFerret={ferretId => {
              link.open(ferretId);
            }}
            rows={read.rows}
          />
        ) : null}
      </section>
    );
  };
};
