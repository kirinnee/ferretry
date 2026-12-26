/**
 * Logins' `logins.missing-tool` slot: a tool is not on this machine, so its card installs it right there, through the one install card
 * every other page uses (one press, its progress, its failure and its "Try again"). The sign-in is told only once the tool is here.
 */
import { isMissingToolSlotProps } from '@ferretry/plugin-logins/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { InstallHarness } from '../features/fleet/runtimes/install-harness.tsx';
import type { LiveRuntimesClient } from '../lib/client.ts';

export function createMissingToolPanel(client: LiveRuntimesClient): AppComponent<PanelProps> {
  return function MissingToolPanel(props: PanelProps): ReactNode {
    if (!isMissingToolSlotProps(props)) return null;
    const { harness, label, onInstalled, onChecked, onWorking, quiet, bare } = props;
    return (
      <InstallHarness
        client={client}
        harness={harness}
        label={label}
        {...(onChecked === undefined ? {} : { onChecked })}
        {...(onWorking === undefined ? {} : { onWorking })}
        {...(quiet === true ? { quiet } : {})}
        {...(bare === true ? { bare } : {})}
        onInstalled={here => {
          if (here) onInstalled();
        }}
      />
    );
  };
}
