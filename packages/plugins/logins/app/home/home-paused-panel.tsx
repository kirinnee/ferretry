/**
 * `home.needs:paused`: one line per login its own budget holds ("OpenRouter is paused by your limit"), with a button to Settings ›
 * Budgets. It counts itself with `useNeeds`: nothing before the first read, nothing drawn when no login is held.
 *
 * It asks for nothing of its own: the budget is a field of every row of `GET /v1/logins`, so it reads the same shared list as
 * "What is left" and the signed-out lines.
 */
import { daemonOfClient, daemonSettingsHref, NeedLine, useNeeds, useOptionalRouter } from '@ferretry/app';
import { CirclePause } from 'lucide-react';
import { pausedLines, pausedWhy } from '../lib/home-logins-model.ts';
import { type HomeLogins, type HomeLoginsClient, useHomeLogins } from '../lib/home-logins-store.ts';
import { Button } from '../ui.ts';

export function HomePausedPanel({
  client,
  store,
  now = Date.now,
}: {
  readonly client: HomeLoginsClient;
  readonly store?: HomeLogins;
  readonly now?: () => number;
}) {
  const read = useHomeLogins(client, store);
  const router = useOptionalRouter();
  const lines = read.kind === 'ready' ? pausedLines(read.list.logins) : [];
  useNeeds(
    'logins.paused',
    read.kind === 'reading'
      ? undefined
      : read.kind === 'failed'
        ? { failed: 'limits' }
        : read.newestFailed === true
          ? { failed: 'limits', drawn: lines.length }
          : read.checking === true
            ? { reading: true, drawn: lines.length }
            : lines.length,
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
          key={line.id}
          title={line.title}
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
