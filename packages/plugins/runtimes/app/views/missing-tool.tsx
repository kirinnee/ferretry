/**
 * Logins' `logins.missing-tool` slot: a sign-in found no tool to sign in with, so it is installed right there, through the one
 * install every other page uses (the plan is shown first, a second press runs it). The sign-in is told only once the tool is here.
 */
import { isMissingToolSlotProps } from '@ferretry/plugin-logins/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { InstallHarness } from '../features/fleet/runtimes/install-harness.tsx';
import type { LiveRuntimesClient } from '../lib/client.ts';

export function createMissingToolPanel(client: LiveRuntimesClient): AppComponent<PanelProps> {
  return function MissingToolPanel(props: PanelProps): ReactNode {
    if (!isMissingToolSlotProps(props)) return null;
    const { harness, label, onInstalled } = props;
    return (
      <InstallHarness
        client={client}
        harness={harness}
        label={label}
        open={`Install ${label}`}
        className="kt-btn w-fit"
        onInstalled={here => {
          if (here) onInstalled();
        }}
      />
    );
  };
}
