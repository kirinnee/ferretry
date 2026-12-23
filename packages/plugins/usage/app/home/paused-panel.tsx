/**
 * `home.needs:paused`: one line per login its own budget holds ("OpenRouter is paused by your limit"), with a button to Settings ›
 * Budgets. Counts itself with `useNeeds`: nothing before the first read, nothing drawn when no login is held.
 *
 * Reads `GET /v1/usage/budgets` on opening, again when Usage says a login was paused or resumed and when the page is shown again.
 * The logins' names (`GET /v1/logins`) are read only while some login is held, so a calm machine pays one request.
 */
import { daemonOfClient, daemonSettingsHref, NeedLine, useNeeds, useOptionalRouter } from '@ferretry/app';
import { Button, useDocumentVisible } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { chipNames, type LoginList, LoginListSchema } from '@ferretry/plugin-logins/contract';
import { CirclePause } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type BudgetsView, BudgetsViewSchema, LoginPaused, LoginResumed } from '../../contract/index.ts';
import type { UsageClient } from '../shell.ts';
import { type PausedLine, pausedLines, pausedWhy } from './paused-model.ts';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly lines: readonly PausedLine[]; readonly names: ReadonlyMap<string, string> }
  | { readonly kind: 'failed' };

export type PausedClient = UsageClient & Partial<Pick<PluginClient, 'subscribe'>>;

/** The names of the held logins, as Logins says them. A list that cannot be read leaves the id. */
async function namesOf(client: PausedClient, lines: readonly PausedLine[]): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  if (lines.length === 0) return names;
  try {
    const list: LoginList = LoginListSchema.parse(await client.call('GET /v1/logins'));
    const said = chipNames(list.logins);
    list.logins.forEach((login, at) => {
      const name = said[at];
      if (name !== undefined) names.set(login.id, name);
    });
  } catch {
    // The id still says which login it is.
  }
  return names;
}

export function PausedPanel({
  client,
  now = Date.now,
}: {
  readonly client: PausedClient;
  readonly now?: () => number;
}) {
  const visible = useDocumentVisible();
  const router = useOptionalRouter();
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  useEffect(() => {
    if (!visible) return undefined;
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const view: BudgetsView = BudgetsViewSchema.parse(await client.call('GET /v1/usage/budgets'));
        const lines = pausedLines(view);
        const names = await namesOf(client, lines);
        if (!cancelled) setRead({ kind: 'ready', lines, names });
      } catch {
        // A failed read keeps what was known; with nothing known it says it could not check.
        if (!cancelled) setRead(held => (held.kind === 'ready' ? held : { kind: 'failed' }));
      }
    };
    void load();
    const stops = [
      client.subscribe?.(LoginPaused, () => void load()),
      client.subscribe?.(LoginResumed, () => void load()),
    ];
    return () => {
      cancelled = true;
      for (const stop of stops) stop?.();
    };
  }, [client, visible]);
  const lines = read.kind === 'ready' ? read.lines : [];
  useNeeds(
    'usage.paused',
    read.kind === 'reading' ? undefined : read.kind === 'failed' ? { failed: 'limits' } : lines.length,
  );
  if (read.kind !== 'ready') return null;
  const daemon = daemonOfClient(client);
  const to = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'usage', 'budgets');
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <>
      {lines.map(line => (
        <NeedLine
          icon={<CirclePause size={17} />}
          key={`${line.login}/${line.period}`}
          title={`${read.names.get(line.login) ?? line.login} is paused by your limit`}
          tone="warn"
          why={pausedWhy(line, now(), zone)}
        >
          <Button
            onClick={() => {
              if (to !== undefined) router?.navigate(to);
            }}
          >
            Change
          </Button>
        </NeedLine>
      ))}
    </>
  );
}
