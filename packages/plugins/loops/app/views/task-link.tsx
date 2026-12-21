/**
 * A task's id as a link to its page (Work E16): the shell's own address for Board's `task` screen under THIS machine (`/d/<machine>/task/F2`),
 * and the shell router moves the page on a plain click. Where no shell route table answers (a harness), the id is plain text:
 * a link to a made-up address would go nowhere.
 */

import { daemonOfClient, useOptionalRouter, useScreenHref } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';

export function TaskLink({
  client,
  id,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly id: string;
}): ReactNode {
  const hrefOf = useScreenHref();
  const router = useOptionalRouter();
  const daemon = daemonOfClient(client);
  const to = daemon === undefined ? undefined : hrefOf(daemon, 'board', 'task', { id });
  if (to === undefined) return <span>{id}</span>;
  return (
    <RouteLink onNavigate={target => router?.navigate(target)} to={to}>
      {id}
    </RouteLink>
  );
}
