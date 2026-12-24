/**
 * PACK MODE ON ONE FERRET: a "Pack mode" switch beside the ferret; what the switch did is the page's own line (`pageLines`)
 * (docs/pack-mode.md).
 *
 * The switch decides only what the ferret is TOLD — that it may delegate to helpers and pick the model each runs on. Its
 * instructions were fixed when it started, so a change takes effect at its next launch and nothing is sent to it; the
 * daemon's own `note` says so, and the host shows it. The machine's own switch and the depth limit still apply on top of it.
 *
 * The daemon has no read of one ferret's switch yet (PENDING.md, "One ferret's own switch"), so the state shown is
 * the answer the daemon last gave on this page, and ON — what absent means — until then. The answer is kept, so the toggle
 * never flips back under the reader.
 */

import { endpointsClient } from '@ferretry/kernel/manifest';
import { useCallback, useMemo, useState } from 'react';
import { PacksEndpoints } from '../../../contract/endpoints.ts';
import { type PacksClient, refusalSentence } from '../../lib/client.ts';
import { cn, daemonOfClient, pageLines } from '../../ui.ts';

export interface PackFerretSwitch {
  /** Whether one ferret may delegate, with the answer the daemon last gave. */
  readonly onFor: (ferretId: string) => boolean;
  /** Switches one ferret. The answer and a refusal are both said on the page's line. */
  readonly tap: (ferretId: string, next: boolean) => Promise<void>;
}

export function usePackFerretSwitch({ client }: { readonly client: PacksClient }): PackFerretSwitch {
  const api = useMemo(() => endpointsClient(PacksEndpoints, client), [client]);
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map());

  const onFor = useCallback((ferretId: string) => answered.get(ferretId) ?? true, [answered]);

  const tap = useCallback(
    async (ferretId: string, next: boolean) => {
      const about = { daemon: daemonOfClient(client), ferret: ferretId, act: 'pack-mode' };
      pageLines.drop(about);
      try {
        const result = await api.setSwitch({ params: { ferretId }, body: { enabled: next } });
        setAnswered(current => new Map(current).set(ferretId, next));
        pageLines.say(about, { kind: 'answer', says: `: ${result.note}` });
      } catch (reason) {
        pageLines.say(about, { kind: 'refused', says: `’s Pack mode was not switched: ${refusalSentence(reason)}` });
      }
    },
    [api, client],
  );

  return { onFor, tap };
}

/** The switch: one checkbox row, labelled by what it decides. */
export function PackSwitchRow({
  ferretId,
  control,
}: {
  readonly ferretId: string;
  readonly control: PackFerretSwitch;
}) {
  const on = control.onFor(ferretId);
  return (
    <label
      className={cn('flex min-h-[44px] cursor-pointer items-center gap-2 text-ui', on ? 'text-fg' : 'text-muted')}
      data-pack-ferret-switch=""
    >
      <input
        type="checkbox"
        role="switch"
        aria-checked={on}
        checked={on}
        onChange={event => void control.tap(ferretId, event.currentTarget.checked)}
      />
      <span>Pack mode</span>
      <span className="text-meta text-faint">{on ? 'On · next launch' : 'Off · next launch'}</span>
    </label>
  );
}
