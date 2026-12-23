/**
 * The one line on a login's own page that says which harnesses can use it: "Works with: Claude Code, OpenCode, Ferretry and 2 more", the
 * ones on this machine first. It is said here and as the choice in Add runtime, and nowhere else: a runtime has one harness.
 */

import { useEffect, useState } from 'react';
import { z } from 'zod';
import { harnessName } from '../../contract/harness-words.ts';
import type { LoginView } from '../../contract/index.ts';
import type { LoginsClient } from '../lib/client.ts';
import { loginHarnesses } from '../lib/logins-view.ts';

/** The three facts this line takes from Runtimes' machine read; Runtimes builds on Logins, so its contract is not imported here. */
const ToolsSchema = z.object({
  tools: z.array(z.object({ harness: z.string(), label: z.string(), installed: z.boolean() })),
});
export type HarnessOnMachine = z.infer<typeof ToolsSchema>['tools'][number];

/** How many are named before the rest are counted. */
const NAMED = 3;

export const worksWithWords = (login: LoginView, tools: readonly HarnessOnMachine[]): string => {
  const known = new Map(tools.map(tool => [tool.harness, tool]));
  const names = loginHarnesses(login)
    .toSorted((a, b) => Number(known.get(b)?.installed ?? false) - Number(known.get(a)?.installed ?? false))
    .map(harness => known.get(harness)?.label ?? harnessName(harness));
  const rest = names.length - NAMED;
  // "and 1 more" is as long as the name it hides.
  if (rest > 1) return `${names.slice(0, NAMED).join(', ')} and ${String(rest)} more`;
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
};

export function WorksWith({ login, client }: { readonly login: LoginView; readonly client: LoginsClient }) {
  const [tools, setTools] = useState<readonly HarnessOnMachine[] | null>(null);
  useEffect(() => {
    let live = true;
    client
      .call('GET /v1/runtimes/machine', { quiet: true })
      .then(answer => ToolsSchema.parse(answer).tools)
      // Runtimes off or an older answer: the names alone are still true.
      .catch(() => [])
      .then(found => {
        if (live) setTools(found);
      });
    return () => {
      live = false;
    };
  }, [client]);
  if (tools === null) return null;
  return (
    <p className="m-0 text-ui text-muted" data-login-works-with="">
      Works with: {worksWithWords(login, tools)}
    </p>
  );
}
