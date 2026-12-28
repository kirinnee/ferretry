/**
 * Logins' `logins.remove-in-use` slot: the choice a login's removal needs while runtimes still use it. The daemon moves them and
 * removes the login in one apply (`credential.remove`); this only asks which runtime goes where.
 */
import { isRemoveInUseSlotProps } from '@ferretry/plugin-logins/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { RemoveLoginInUse } from '../features/fleet/runtimes/remove-login-in-use.tsx';
import type { LiveRuntimesClient } from '../lib/client.ts';

export function createRemoveInUsePanel(client: LiveRuntimesClient): AppComponent<PanelProps> {
  return function RemoveInUsePanel(props: PanelProps): ReactNode {
    if (!isRemoveInUseSlotProps(props)) return null;
    return <RemoveLoginInUse client={client} {...props} />;
  };
}
