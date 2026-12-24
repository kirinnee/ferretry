/**
 * The notices of {@link loginFileNotices} on Settings › Runtimes: read when the page opens and again whenever the kernel says a
 * login file moved (written, held, confirmed, broken or fixed). Nothing is drawn while every login file is in order, and a
 * machine that cannot be read says nothing here (the page's own failure line stands).
 */
import { ConfigChanged } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useState } from 'react';
import { readConfigStatus } from '../../../lib/config-files.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
import { loginFileNotices } from './login-file-notices.ts';

export function LoginFileNotices({ client }: { readonly client: LiveRuntimesClient }) {
  const [notices, setNotices] = useState<readonly string[]>([]);
  const read = useCallback(async (): Promise<void> => {
    try {
      setNotices(loginFileNotices(await readConfigStatus(client)));
    } catch {
      setNotices([]);
    }
  }, [client]);
  useEffect(() => {
    void read();
    return client.subscribe?.(ConfigChanged, frame => {
      if (frame.plugin === 'logins') void read();
    });
  }, [client, read]);
  if (notices.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-login-file-notices="">
      {notices.map(notice => (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-login-file-notice="" key={notice}>
          {notice}
        </p>
      ))}
    </div>
  );
}
