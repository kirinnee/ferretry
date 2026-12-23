/**
 * `home.needs:signed-out`: one line per login that needs sign-in, each with a button to where it is signed in today
 * (Settings › Logins). It counts itself with `useNeeds`: nothing before the first read, nothing drawn when none is signed out.
 */
import { daemonOfClient, daemonSettingsHref, NeedLine, useNeeds, useOptionalRouter } from '@ferretry/app';
import { LogIn } from 'lucide-react';
import { signedOutLines } from '../lib/home-logins-model.ts';
import { type HomeLogins, type HomeLoginsClient, useHomeLogins } from '../lib/home-logins-store.ts';
import { Button } from '../ui.ts';

export function HomeSignedOutPanel({
  client,
  store,
}: {
  readonly client: HomeLoginsClient;
  readonly store?: HomeLogins;
}) {
  const read = useHomeLogins(client, store);
  const router = useOptionalRouter();
  const daemon = daemonOfClient(client);
  const lines = read.kind === 'ready' ? signedOutLines(read.list.logins) : [];
  useNeeds(
    'logins.signed-out',
    read.kind === 'reading'
      ? undefined
      : read.kind === 'failed'
        ? { failed: 'sign-ins' }
        : read.newestFailed === true
          ? { failed: 'sign-ins', drawn: lines.length }
          : read.checking === true
            ? { reading: true, drawn: lines.length }
            : lines.length,
  );
  if (read.kind !== 'ready') return null;
  const to = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'logins', 'logins');
  const go = (): void => {
    if (to !== undefined) router?.navigate(to);
  };
  return (
    <>
      {lines.map(line => (
        <NeedLine
          icon={<LogIn size={17} />}
          key={line.kind === 'login' ? line.id : 'more'}
          title={line.title}
          tone={line.kind === 'login' ? 'err' : 'warn'}
          why={line.kind === 'login' ? 'No ferret can start on it.' : 'Open Logins to sign each one in.'}
        >
          <Button onClick={go}>{line.kind === 'login' ? 'Sign in' : 'Open Logins'}</Button>
        </NeedLine>
      ))}
    </>
  );
}
