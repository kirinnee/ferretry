import { daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { Fragment } from 'react';
import type { LoginView } from '../../contract/index.ts';
import { loginUsedBy } from '../lib/logins-view.ts';

/** "Used by 2 runtimes: ds, ds-auto (made automatically)": each name of a line that has an automatic runtime links to its page. */
export function UsedByLine({
  login,
  title,
  daemon,
}: {
  readonly login: LoginView;
  /** What the login's card is called. */
  readonly title: string;
  readonly daemon: string | undefined;
}) {
  const router = useOptionalRouter();
  const { lead, names } = loginUsedBy(login, title);
  if (names.length === 0) return <>{lead}</>;
  return (
    <>
      {lead}{' '}
      {names.map((entry, index) => {
        const to =
          daemon === undefined
            ? undefined
            : `${daemonSettingsHref(daemon, 'runtimes', 'runtimes')}#machines/${encodeURIComponent(daemon)}/runtimes/${encodeURIComponent(entry.name)}`;
        return (
          <Fragment key={entry.name}>
            {index === 0 ? '' : ', '}
            {to === undefined ? (
              (entry.shown ?? entry.name)
            ) : (
              <a
                className="text-accent underline"
                href={to}
                data-login-used-by-runtime={entry.name}
                onClick={event => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  if (router === null) return;
                  event.preventDefault();
                  router.navigate(to);
                }}
              >
                {entry.shown ?? entry.name}
              </a>
            )}
            {entry.note}
          </Fragment>
        );
      })}
    </>
  );
}
