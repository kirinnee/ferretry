/**
 * The card of {@link loginFileNotices} on Settings › Runtimes: ONE card, a line per login by its name, worst first, each with an
 * Open link to Settings › Files. Read when the page opens and again whenever the kernel says a login file moved (written, held,
 * confirmed, broken or fixed). Nothing is drawn while every login file is in order, and a machine that cannot be read says nothing
 * here (the page's own failure line stands).
 *
 * Two quick changes start two reads, and the older answer can come last: every read is counted and only the newest is drawn. A
 * read that fails keeps the lines already drawn instead of wiping them.
 */
import { daemonSettingsHref } from '@ferretry/app';
import { ConfigChanged } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ConfigStatusView, readConfigStatus } from '../../../lib/config-files.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
import { currentDaemon, followInApp } from '../shell/machine-route.ts';
import { loginFileNotices } from './login-file-notices.ts';

export function LoginFileNotices({
  client,
  knownLogins,
}: {
  readonly client: LiveRuntimesClient;
  /** The ids of the logins the page has loaded: each has a version in effect. */
  readonly knownLogins: readonly string[];
}) {
  const [status, setStatus] = useState<ConfigStatusView | undefined>(undefined);
  const newest = useRef(0);
  const read = useCallback(async (): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    try {
      const next = await readConfigStatus(client);
      if (mine === newest.current) setStatus(next);
    } catch {
      // Keep what is drawn: a failed re-read says nothing new.
    }
  }, [client]);
  useEffect(() => {
    void read();
    return client.subscribe?.(ConfigChanged, frame => {
      if (frame.plugin === 'logins') void read();
    });
  }, [client, read]);
  const notices = useMemo(
    () => (status === undefined ? [] : loginFileNotices(status, new Set(knownLogins))),
    [status, knownLogins],
  );
  if (notices.length === 0) return null;
  const daemon = currentDaemon();
  return (
    <section
      role="status"
      aria-label="Login files that need you"
      className="kt-panel flex min-w-0 flex-col gap-1 p-4"
      data-login-file-notices=""
    >
      <h3 className="m-0 text-ui font-semibold text-fg">Login files that need you</h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {notices.map(notice => (
          <li
            key={notice.id}
            className="flex min-w-0 items-center justify-between gap-x-3 border-t border-border py-2 first:border-t-0 md:py-0.5"
            data-login-file-notice={notice.id}
          >
            <p className="m-0 min-w-0 flex-1 break-words text-cell leading-base text-fg">
              <strong className="font-semibold">{notice.id}</strong>:{' '}
              {notice.danger === '' ? null : <span className="text-err">{notice.danger}</span>}
              {notice.danger === '' ? '' : ' '}
              {notice.words}
            </p>
            {daemon === null ? null : (
              <a
                className="inline-flex min-h-[44px] items-center justify-end text-cell text-accent underline"
                href={`${daemonSettingsHref(daemon, 'kernel', 'files')}?file=${encodeURIComponent(`logins/${notice.id}.yaml`)}`}
                aria-label={`Open ${notice.id}`}
                onClick={followInApp}
                data-login-file-open={notice.id}
              >
                Open
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
