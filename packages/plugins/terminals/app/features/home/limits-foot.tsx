/**
 * `home.foot`: "Ferrets have no memory limit on this computer" on a computer's first page, and nothing at all while the limits work, were
 * switched off by a person, are not known yet, or this device may not read them. It leads to Settings › Ferret limits, which says why and what to do.
 *
 * ONE read when the page opens and one when the computer comes back; no timer.
 */
import { daemonOfClient, daemonSettingsHref, QuietFact, useMachineAway, useRead } from '@ferretry/app';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { LimitsPanelView } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import type { TerminalsApi } from '../../lib/plugin-client.ts';

/** The line, or nothing when there is nothing to say. */
export const noMemoryLimitLine = (view: LimitsPanelView | undefined): string | undefined =>
  view?.noMemoryLimit === undefined ? undefined : 'Ferrets have no memory limit on this computer. See what to do';

export const createLimitsFootPanel = (client: PluginClient, api: Pick<TerminalsApi, 'limits'>) =>
  function LimitsFootPanel(_props: PanelProps) {
    const daemon = daemonOfClient(client) ?? 'this';
    const { value, refresh } = useRead(call => api.limits(call), [api]);
    useMachineAway(daemon, () => void refresh());
    const line = noMemoryLimitLine(value);
    if (line === undefined) return null;
    return (
      <QuietFact to={daemonSettingsHref(daemon, manifest.id, 'limits')} tone="warn">
        {line}
      </QuietFact>
    );
  };
