/**
 * `home.needs:signed-out`: one line per login that needs a sign-in or its key, each with a button to where that is done
 * (Settings › Logins). It counts itself with `useNeeds`: nothing before the first read, nothing drawn when none is signed out.
 */
import { daemonOfClient, daemonSettingsHref, NeedLine, useNeeds, useOptionalRouter } from '@ferretry/app';
import { KeyRound, LogIn } from 'lucide-react';
import { type SignedOutLine, signedOutLines } from '../lib/home-logins-model.ts';
import { type HomeLogins, type HomeLoginsClient, useHomeLogins } from '../lib/home-logins-store.ts';
import { Button } from '../ui.ts';

/** What a line says under its title, and what its one button is called. */
const wordsOf = (line: SignedOutLine): { readonly why: string; readonly button: string } => {
  if (line.kind === 'login')
    return { why: 'No ferret can start on it.', button: line.needs === 'key' ? 'Add key' : 'Sign in' };
  return {
    why: line.needs === 'either' ? 'Open Logins to see what each one needs.' : 'Open Logins to sign each one in.',
    button: 'Open Logins',
  };
};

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
          icon={line.needs === 'key' ? <KeyRound size={17} /> : <LogIn size={17} />}
          key={line.kind === 'login' ? line.id : 'more'}
          title={line.title}
          tone={line.kind === 'login' ? 'err' : 'warn'}
          why={wordsOf(line).why}
        >
          <Button onClick={go}>{wordsOf(line).button}</Button>
        </NeedLine>
      ))}
    </>
  );
}
