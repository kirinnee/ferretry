/**
 * Logins' `logins.works-with` slot: the one line on a login's own page that says which harnesses can use it: "Works with: Claude Code,
 * OpenCode, Ferretry and 2 more". Only those on this machine are named: one the person never put here is not (owner, 2026-12-22). With none
 * of them here it names what the login needs. It is said here and as the choice in Add runtime, and nowhere else.
 */
import { isWorksWithSlotProps } from '@ferretry/plugin-logins/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { harnessName } from '../../contract/harness-words.ts';
import type { MachineView, RuntimeView } from '../../contract/index.ts';
import { readRuntimeCatalog } from '../features/fleet/components/account-catalog.ts';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { AccountUses } from './account-uses.tsx';

type HarnessOnMachine = Pick<MachineView['tools'][number], 'harness' | 'label' | 'installed'>;

/** How many are named before the rest are counted. */
const NAMED = 3;

export const worksWithWords = (harnesses: readonly string[], tools: readonly HarnessOnMachine[]): string => {
  const known = new Map<string, HarnessOnMachine>(tools.map(tool => [tool.harness, tool]));
  const here = harnesses.filter(harness => known.get(harness)?.installed === true);
  const names = (here.length === 0 ? harnesses : here).map(
    harness => known.get(harness)?.label ?? harnessName(harness),
  );
  const rest = names.length - NAMED;
  // "and 1 more" is as long as the name it hides.
  if (rest > 1) return `${names.slice(0, NAMED).join(', ')} and ${String(rest)} more`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
};

export function createWorksWithPanel(client: LiveRuntimesClient): AppComponent<PanelProps> {
  return function WorksWithPanel(props: PanelProps): ReactNode {
    const [seen, setSeen] = useState<{
      readonly machine: MachineView | null;
      readonly runtimes: readonly RuntimeView[] | null;
    } | null>(null);
    useEffect(() => {
      let live = true;
      Promise.all([
        client.call<MachineView>('GET /v1/runtimes/machine', { quiet: true }).catch(() => null),
        readRuntimeCatalog(client, { quiet: true })
          .then(catalog => catalog.runtimes)
          // The catalog cannot be read now: the page says so, which is not the same as nobody using the account.
          .catch(() => null),
      ]).then(([machine, runtimes]) => {
        if (live) setSeen({ machine, runtimes });
      });
      return () => {
        live = false;
      };
    }, []);
    if (seen === null || !isWorksWithSlotProps(props)) return null;
    // A page that names its account gets the two sections; one that does not keeps the one line.
    if (props.loginId === undefined)
      return (
        <p className="m-0 text-ui text-muted" data-login-works-with="">
          Works with: {worksWithWords(props.harnesses, seen.machine?.tools ?? [])}
        </p>
      );
    return (
      <AccountUses
        machine={seen.machine}
        runtimes={seen.runtimes}
        loginId={props.loginId}
        name={props.name ?? props.loginId}
        harnesses={props.offeredFor ?? props.harnesses}
        planLines={props.planWarnings}
      />
    );
  };
}
