/** The Warden's first-run step (`warden.warden`): the one simple page, over the plugin client of the machine being set up. */

import type { StepHost } from '@ferretry/kernel/contract';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { WardenStepPage, type WardenStepDeps } from '../features/onboarding/warden-step-page.tsx';
import { readAccountPickerCatalog } from '../lib/account-picker.ts';
import { putJevKey, readJevStored } from '../lib/jev-key.ts';
import { readSetupAnswer, writeSetupAnswer } from '../lib/setup-answer.ts';
import { readPasskeyAsked } from '../lib/grants.ts';
import { readSpeedups } from '../lib/speedups.ts';
import { wardenClientOf } from '../lib/warden-client.ts';

/** The route's reply is `{ path, exists, text, state, … }`; the page reads only whether the file is there. */
const FileSchema = z.looseObject({
  exists: z.boolean(),
  state: z.string().optional(),
  inEffect: z.boolean().optional(),
});

/** The deps of one machine's Warden page: shared by the setup rail's step and the one quiet offer. */
export const depsOf = (client: PluginClient): Omit<WardenStepDeps, 'keyUrl'> => ({
  client: wardenClientOf(client),
  // QUIET: the page reads on its own when it mounts, so a step-up the machine wants asks nobody.
  readFile: async () => {
    const file = FileSchema.parse(
      await client.call<unknown>('GET /v1/config/file', { query: { path: 'warden.yaml' }, quiet: true }),
    );
    // A file that does not check AND has no good older copy in effect: the machine runs on its fail-closed numbers.
    return { exists: file.exists, unreadable: file.state === 'invalid' && file.inEffect === false };
  },
  readKey: named => readJevStored(client, named),
  putKey: value => putJevKey(client, value),
  readAccounts: async () => {
    const catalog = await readAccountPickerCatalog(client);
    return catalog === 'off' ? 'off' : catalog.accounts;
  },
  readAnswer: () => readSetupAnswer(client),
  writeAnswer: answer => writeSetupAnswer(client, answer),
  readPasskeyAsked: () => readPasskeyAsked(client),
});

/** Where to get a Jev key, from the machine's own Speed-ups description (absent with Voice off: the page then names no link). */
export const useJevKeyUrl = (client: PluginClient): string | undefined => {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void readSpeedups(client)
      .then(view => {
        if (live && view !== 'off') setUrl(view.providers.find(provider => provider.provider === 'jev')?.keyUrl);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  return url;
};

export function createWardenOnboarding(client: PluginClient) {
  return function WardenOnboarding(props: PanelProps) {
    const base = useMemo(() => depsOf(client), []);
    const keyUrl = useJevKeyUrl(client);
    const deps = useMemo<WardenStepDeps>(() => ({ ...base, keyUrl }), [base, keyUrl]);
    const step: StepHost | undefined = props.step;
    return <WardenStepPage deps={deps} step={step} />;
  };
}
