import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { PackNote, PackSwitchRow, usePackFerretSwitch } from '../features/pack/pack-ferret-switch.tsx';
import type { PacksClient } from '../lib/client.ts';

/**
 * The `conversation.modes` panel `pack-mode` (the ferret's Modes menu): the "Pack mode" switch for one ferret, the same
 * row and the same rules as the other modes (Agenda mode, Hypermedia…). The daemon decides who may set it; its note
 * ("takes effect at the next launch") and a refusal are said in the line under the switch. It was only on the Helpers
 * tab before, which is why the Modes menu looked as if Pack mode were missing.
 */
export const createPanel = (client: PacksClient): AppComponent<PanelProps> =>
  function PackModePanel({ subject }: PanelProps) {
    const control = usePackFerretSwitch({ client });
    if (subject === undefined) return null;
    return (
      <section aria-label="Pack mode" data-panel="pack-mode">
        <PackSwitchRow ferretId={subject} control={control} />
        <PackNote note={control.note} dismiss={control.dismiss} />
      </section>
    );
  };
