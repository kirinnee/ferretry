/**
 * The switches "May move by itself" and the button "Fill in the recommended values", as pure functions: no state, no daemon.
 * Names only. The form only DRAWS what these say; one Save sends it all (`autoMoveLogins` beside the settings patch).
 */

import { type OnePressReport, onePressSentence, type WardenAutoMoveLogins } from '../../../contract/one-press.ts';
import type { LoginMark } from '../../lib/login-marks.ts';
import type { WardenConfig } from '../../wire.ts';
import type { JevKeyStatus } from './warden-settings-model.ts';

/** The marks one Save changes: logins now on that the person switched off, and logins now off that they switched on. */
export function marksChange(
  saved: readonly LoginMark[],
  on: ReadonlySet<string>,
): WardenAutoMoveLogins | undefined {
  const allow = saved.filter(login => !login.on && on.has(login.id)).map(login => login.id);
  const stop = saved.filter(login => login.on && !on.has(login.id)).map(login => login.id);
  return allow.length === 0 && stop.length === 0 ? undefined : { allow, stop };
}

/** The names of the logins in a change, as the line beside Save says them. */
export const markNames = (saved: readonly LoginMark[], ids: readonly string[]): string =>
  ids.map(id => `“${saved.find(login => login.id === id)?.label ?? id}”`).join(', ');

/** What the page says about a save that did not finish (a file whose write left no word, or half the files): daemon words, the same everywhere. */
export const unfinishedLine = (report: OnePressReport | undefined): string | undefined =>
  report?.unfinished === true ? `The last save did not finish. ${onePressSentence(report)}` : undefined;

/** One row of the recommended values: the value now, the value it gets, and why in one plain line. */
export interface RecommendedRow {
  readonly id: string;
  readonly label: string;
  readonly was: string;
  readonly becomes: string;
  readonly why: string;
  readonly apply: (config: WardenConfig) => WardenConfig;
}

const onOff = (on: boolean): string => (on ? 'on' : 'off');

/**
 * THE CLOSED LIST (owner's decision of 2026-12-25, brent): an AI on your own login may investigate; Jev on ONLY when its key is
 * in the Vault; investigation effort low. Caps, who may act alone, the move targets and every login's mark are NEVER touched: a
 * button never raises money or authority by itself. A row that already has the value is not a row.
 */
export function recommendedRows(config: WardenConfig, jevKey: JevKeyStatus): readonly RecommendedRow[] {
  const rows: RecommendedRow[] = [
    {
      id: 'layers.llm',
      label: 'An AI on your own login investigates stuck ferrets',
      was: onOff(config.layers.llm),
      becomes: 'on',
      why: 'It looks at a ferret that looks stuck and says what to do. It spends from your own login, never past the daily amount below.',
      apply: next => ({ ...next, layers: { ...next.layers, llm: true } }),
    },
    {
      id: 'investigation.effort',
      label: 'How hard the investigation thinks',
      was: config.investigation.effort,
      becomes: 'low',
      why: 'The cheapest setting; raise it later if you want more care.',
      apply: next => ({ ...next, investigation: { ...next.investigation, effort: 'low' } }),
    },
    ...(jevKey.state === 'set'
      ? [
          {
            id: 'layers.jev',
            label: 'Jev looks at ferrets that look stuck',
            was: onOff(config.layers.jev),
            becomes: 'on',
            why: 'Your Jev key is stored. It spends up to the daily amount below.',
            apply: (next: WardenConfig): WardenConfig => ({ ...next, layers: { ...next.layers, jev: true } }),
          },
        ]
      : []),
  ];
  return rows.filter(row => row.was !== row.becomes);
}

/** The one line the button adds when Jev cannot be offered: it needs something only the owner can give. */
export const jevNeedsKeyLine = (jevKey: JevKeyStatus): string | undefined =>
  jevKey.state === 'set' ? undefined : 'Jev stays off: it needs a key from you.';
