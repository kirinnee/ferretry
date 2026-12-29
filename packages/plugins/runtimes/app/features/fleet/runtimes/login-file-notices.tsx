/**
 * The notices of {@link loginFileNotices} on Settings › Runtimes: read when the page opens and again whenever the kernel says a
 * login file moved (written, held, confirmed, broken or fixed). Nothing is drawn while every login file is in order, and a
 * machine that cannot be read says nothing here (the page's own failure line stands).
 *
 * Two quick changes start two reads, and the older answer can come last: every read is counted and only the newest is drawn. A
 * read that fails keeps the notices already drawn instead of wiping them.
 */
import { daemonOfClient } from '@ferretry/app';
import { WaitsForYourOk } from '@ferretry/app/ui';
import { ConfigChanged } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ConfigStatusView, readConfigStatus } from '../../../lib/config-files.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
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
  return (
    <div className="flex flex-col gap-1" data-login-file-notices="">
      {notices.map(notice => (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-login-file-notice="" key={notice}>
          {notice}
        </p>
      ))}
      <WaitsForYourOk daemon={daemonOfClient(client)} file="logins/" onAnswered={() => void read()} />
    </div>
  );
}
