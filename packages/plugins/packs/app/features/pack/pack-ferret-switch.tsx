/**
 * PACK MODE ON ONE FERRET: a "Pack mode" switch beside the ferret; what the switch did is the page's own line (`pageLines`)
 * (docs/pack-mode.md).
 *
 * The switch decides only what the ferret is TOLD — that it may delegate to helpers and pick the model each runs on. Its
 * instructions were fixed when it started, so a change takes effect at its next launch and nothing is sent to it; the
 * daemon's own `note` says so, and the host shows it. The machine's own switch and the depth limit still apply on top of it.
 *
 * The state is read when the switch is drawn (`GET …/pack/switch`), and says neither on nor off until it is known; a reading that
 * failed says so and can be asked for again. Once switched, the
 * daemon's answer is kept, so the toggle never flips back under the reader. An answer that got lost is looked up again, and what is true
 * is said (`pressMode`).
 */

import { endpointsClient } from '@ferretry/kernel/manifest';
import { plainReading, pressedLine, pressMode } from '@ferretry/plugin-conversation/contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PacksEndpoints } from '../../../contract/endpoints.ts';
import { type PacksClient, refusalSentence } from '../../lib/client.ts';
import { ActionButton, cn, daemonOfClient, keptFirst, pageLines, useAhead } from '../../ui.ts';

export interface PackFerretSwitch {
  /** Whether one ferret may delegate, as the daemon said it last; `undefined` until it was read. */
  readonly onFor: (ferretId: string) => boolean | undefined;
  /** Reads one ferret's switch, what this device keeps of it first; what a press here was answered wins over both. */
  readonly read: (ferretId: string) => Promise<void>;
  /** Switches one ferret. The answer and a refusal are both said on the page's line. */
  readonly tap: (ferretId: string, next: boolean) => Promise<void>;
}

export function usePackFerretSwitch({ client }: { readonly client: PacksClient }): PackFerretSwitch {
  const api = useMemo(() => endpointsClient(PacksEndpoints, client), [client]);
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map());

  const onFor = useCallback((ferretId: string) => answered.get(ferretId), [answered]);

  const pressedHere = useRef(new Set<string>());
  const ahead = useAhead();
  const read = useCallback(
    async (ferretId: string) => {
      const show = ({ enabled }: { readonly enabled: boolean }): void => {
        if (!pressedHere.current.has(ferretId))
          setAnswered(current =>
            current.get(ferretId) === enabled ? current : new Map(current).set(ferretId, enabled),
          );
      };
      const readFrom = (from: PacksClient) =>
        endpointsClient(PacksEndpoints, from).readSwitch({ params: { ferretId } });
      show(await keptFirst(client, readFrom, show, { ahead }));
    },
    [client, ahead],
  );

  const tap = useCallback(
    async (ferretId: string, next: boolean) => {
      const about = { daemon: daemonOfClient(client), ferret: ferretId, act: 'pack-mode' };
      pageLines.drop(about);
      const pressed = await pressMode('Pack mode', next, {
        write: async () => {
          const { restartRequired, note } = await api
            .setSwitch({ params: { ferretId }, body: { enabled: next } })
            // The machine's own words, or a plain sentence where it gave none; its status says whether anything can have changed.
            .catch((reason: unknown) => {
              throw Object.assign(new Error(refusalSentence(reason)), {
                status: (reason as { readonly status?: unknown } | null)?.status,
              });
            });
          return { ferret: ferretId, enabled: next, restartRequired, note };
        },
        read: async () => plainReading('Pack mode', (await api.readSwitch({ params: { ferretId } })).enabled),
      });
      const { enabled } = pressed;
      if (enabled !== undefined) {
        pressedHere.current.add(ferretId);
        setAnswered(current => new Map(current).set(ferretId, enabled));
      }
      pageLines.say(about, pressedLine(pressed));
    },
    [api, client],
  );

  return { onFor, read, tap };
}

/** The switch: one checkbox row, labelled by what it decides. */
export function PackSwitchRow({
  ferretId,
  control,
}: {
  readonly ferretId: string;
  readonly control: PackFerretSwitch;
}) {
  const { onFor, read, tap } = control;
  const [failed, setFailed] = useState(false);
  const look = useCallback(async () => await read(ferretId).catch(() => setFailed(true)), [read, ferretId]);
  useEffect(() => {
    setFailed(false);
    void look();
  }, [look]);
  const known = onFor(ferretId);
  const on = known === true;
  const row = (
    <label
      className={cn('flex min-h-[44px] cursor-pointer items-center gap-2 text-ui', on ? 'text-fg' : 'text-muted')}
      data-pack-ferret-switch=""
    >
      <input
        type="checkbox"
        role="switch"
        aria-checked={on}
        checked={on}
        disabled={known === undefined}
        onChange={event => void tap(ferretId, event.currentTarget.checked)}
      />
      <span>Pack mode</span>
      <span className="text-meta text-faint">
        {known === undefined ? (failed ? 'Could not read it' : '') : on ? 'On · next launch' : 'Off · next launch'}
      </span>
    </label>
  );
  if (known !== undefined || !failed) return row;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {row}
      <ActionButton className="min-h-[44px]" onAction={look}>
        Try again
      </ActionButton>
    </div>
  );
}
