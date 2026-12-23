/**
 * Logins' `logins.works-with` slot: the one line on a login's own page that says which harnesses can use it: "Works with: Claude Code,
 * OpenCode, Ferretry and 2 more", the ones on this machine first. It is said here and as the choice in Add runtime, and nowhere else: a
 * runtime has one harness.
 */
import { isWorksWithSlotProps } from '@ferretry/plugin-logins/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { harnessName } from '../../contract/harness-words.ts';
import type { MachineView } from '../../contract/index.ts';
import type { LiveRuntimesClient } from '../lib/client.ts';

type HarnessOnMachine = Pick<MachineView['tools'][number], 'harness' | 'label' | 'installed'>;

/** How many are named before the rest are counted. */
const NAMED = 3;

export const worksWithWords = (harnesses: readonly string[], tools: readonly HarnessOnMachine[]): string => {
  const known = new Map<string, HarnessOnMachine>(tools.map(tool => [tool.harness, tool]));
  const names = harnesses
    .toSorted((a, b) => Number(known.get(b)?.installed ?? false) - Number(known.get(a)?.installed ?? false))
    .map(harness => known.get(harness)?.label ?? harnessName(harness));
  const rest = names.length - NAMED;
  // "and 1 more" is as long as the name it hides.
  if (rest > 1) return `${names.slice(0, NAMED).join(', ')} and ${String(rest)} more`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
};

export function createWorksWithPanel(client: LiveRuntimesClient): AppComponent<PanelProps> {
  return function WorksWithPanel(props: PanelProps): ReactNode {
    const [tools, setTools] = useState<readonly HarnessOnMachine[] | null>(null);
    useEffect(() => {
      let live = true;
      client
        .call<MachineView>('GET /v1/runtimes/machine', { quiet: true })
        .then(machine => machine.tools)
        // The machine cannot be read now: the names alone are still true.
        .catch(() => [])
        .then(found => {
          if (live) setTools(found);
        });
      return () => {
        live = false;
      };
    }, []);
    if (tools === null || !isWorksWithSlotProps(props)) return null;
    return (
      <p className="m-0 text-ui text-muted" data-login-works-with="">
        Works with: {worksWithWords(props.harnesses, tools)}
      </p>
    );
  };
}
