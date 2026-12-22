/** Re-read `usage.yaml` the moment the kernel says it moved on disk or in state. */

import { ConfigChanged } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef } from 'react';
import type { UsageClient } from '../shell.ts';

/** The daemon's client, with the live frames when the shell gives them (a screen under test is handed `call` alone and hears none). */
export type LiveUsageClient = UsageClient & Partial<Pick<PluginClient, 'subscribe'>>;

/**
 * Calls `onChange` with the frame's disk etag when the kernel's `kernel.config-changed` frame names THIS plugin's file at `path`:
 * written, held for the owner, confirmed, discarded, broken or fixed or removed. The frame carries the path, the state and the
 * disk etag, never the text, so the caller reads the file again. A frame for another file or plugin is ignored.
 */
export function useConfigFileChanges(
  client: LiveUsageClient,
  path: string,
  onChange: (etag: string) => void,
  plugin = 'usage',
): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (client.subscribe === undefined) return;
    return client.subscribe(ConfigChanged, frame => {
      if (frame.plugin === plugin && frame.path === path) latest.current(frame.etag);
    });
  }, [client, path, plugin]);
}
