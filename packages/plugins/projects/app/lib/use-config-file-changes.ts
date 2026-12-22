/** Call back the moment the kernel says one of THIS plugin's files moved on disk or in state. */

import { ConfigChanged } from '@ferretry/kernel/contract';
import { useEffect, useRef } from 'react';
import type { ProjectsClient } from './client.ts';

/**
 * Calls `onChange` when the kernel's `kernel.config-changed` frame names this plugin's file at `path` (under `config/`): written,
 * held for the owner, confirmed, discarded, broken or fixed or removed. The frame carries no text, so the caller reads again.
 * A client with no `subscribe` hears nothing; a frame for another file or plugin is ignored.
 */
export function useConfigFileChanges(
  client: ProjectsClient,
  path: string,
  onChange: () => void,
  plugin = 'projects',
): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (client.subscribe === undefined) return;
    return client.subscribe(ConfigChanged, frame => {
      if (frame.plugin === plugin && frame.path === path) latest.current();
    });
  }, [client, path, plugin]);
}
