/**
 * The switches "Logins ferrets may move between by themselves" and the button "Fill in the recommended values", as pure
 * functions: no state, no daemon. Names only. The form only DRAWS what these say; one Save sends it all (`autoMoveLogins`
 * beside the settings patch).
 */

import { dollars } from '../../../contract/held-words.ts';
import { type OnePressReport, onePressSentence, type WardenAutoMoveLogins } from '../../../contract/one-press.ts';
import { wardenLoosens } from '../../../contract/wire.ts';
import type { LoginMark } from '../../lib/login-marks.ts';
import type { WardenConfig, WardenConfigPatch } from '../../wire.ts';
import type { JevKeyStatus } from './warden-settings-model.ts';

/** The marks one Save changes: logins now on that the person switched off, and logins now off that they switched on. */
export function marksChange(saved: readonly LoginMark[], on: ReadonlySet<string>): WardenAutoMoveLogins | undefined {
  const allow = saved.filter(login => !login.on && on.has(login.id)).map(login => login.id);
  const stop = saved.filter(login => login.on && !on.has(login.id)).map(login => login.id);
  return allow.length === 0 && stop.length === 0 ? undefined : { allow, stop };
}

/** A login as the page names it: its name, and the id behind it when they differ (the passkey window names the id). */
const loginName = (saved: readonly LoginMark[], id: string): string => {
  const label = saved.find(login => login.id === id)?.label ?? id;
  return label === id ? `“${id}”` : `“${label}” (${id})`;
};

/** The names of the logins in a change, as the line beside Save says them. */
export const markNames = (saved: readonly LoginMark[], ids: readonly string[]): string =>
  ids.map(id => loginName(saved, id)).join(', ');

/** What the page says about a save that did not finish: the daemon's words, with each file named by what it holds. */
export function unfinishedLine(
  report: OnePressReport | undefined,
  saved: readonly LoginMark[] = [],
): string | undefined {
  if (report?.unfinished !== true) return undefined;
  const named: OnePressReport = {
    ...report,
    files: report.files.map(step => ({
      ...step,
      file:
        step.kind === 'mark' && step.id !== undefined
          ? `${saved.find(login => login.id === step.id)?.label ?? step.id}’s mark`
          : 'the Warden settings',
    })),
  };
  return `The last save did not finish. ${onePressSentence(named)}`;
}

/** What the page says when only ONE login is switched on, or the moving of ferrets between logins is off. */
export function marksHint(on: ReadonlySet<string>, marks: readonly LoginMark[], movingOn: boolean): string | undefined {
  if (!movingOn) return 'These switches do nothing while “Move the ferret to another login” is off.';
  return marks.filter(login => on.has(login.id)).length === 1
    ? 'Only one login is on, so nothing moves by itself yet. Switch on a second one.'
    : undefined;
}

/** One row of the recommended values: the value now, the value it gets after Save, and why in plain words. */
export interface RecommendedRow {
  readonly id: string;
  readonly label: string;
  readonly was: string;
  readonly becomes: string;
  readonly why: string;
  readonly apply: (config: WardenConfig) => WardenConfig;
  /** Whether a configuration already has this row's value. */
  readonly holds: (config: WardenConfig) => boolean;
  /** Puts back ONLY this row's value, from the page as it was before the button. */
  readonly restore: (config: WardenConfig, before: WardenConfig) => WardenConfig;
}

const onOff = (on: boolean): string => (on ? 'on' : 'off');
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What the AI investigation may do by itself, with the values as the page has them. */
function investigationActs(config: WardenConfig): string {
  const acts = [
    config.mayActAlone.nudge ? 'nudge' : '',
    config.mayActAlone.resume ? 'resume' : '',
    config.mayActAlone.restart ? 'restart' : '',
  ].filter(act => act !== '');
  return acts.length === 0
    ? 'It only tells you what it found.'
    : `It may then ${acts.length === 1 ? acts[0] : `${acts.slice(0, -1).join(', ')} or ${acts[acts.length - 1]}`} a ferret by itself, as set under “May act alone”.`;
}

/**
 * THE CLOSED LIST (brent's pick, 2026-12-25): an AI on your own login may investigate; Jev on ONLY when its key is in the Vault;
 * investigation effort low. Caps, who may act alone, the move targets and every login's mark are NEVER touched: a button never
 * raises money or authority by itself. A row that already has the value is not a row.
 */
export function recommendedRows(config: WardenConfig, jevKey: JevKeyStatus): readonly RecommendedRow[] {
  const rows: RecommendedRow[] = [
    {
      id: 'layers.llm',
      label: 'Investigate stuck ferrets with an AI (LLM investigation)',
      was: onOff(config.layers.llm),
      becomes: 'on',
      why: `It reads a ferret that looks stuck. ${investigationActs(config)} It uses your own login; no new one starts after ${dollars(config.caps.investigationUsdPerDay)} in a day.`,
      apply: next => ({ ...next, layers: { ...next.layers, llm: true } }),
      holds: next => next.layers.llm,
      restore: (next, before) => ({ ...next, layers: { ...next.layers, llm: before.layers.llm } }),
    },
    {
      id: 'investigation.effort',
      label: 'How hard the investigation thinks',
      was: config.investigation.effort,
      becomes: 'low',
      why: 'Low costs least.',
      apply: next => ({ ...next, investigation: { ...next.investigation, effort: 'low' } }),
      holds: next => next.investigation.effort === 'low',
      restore: (next, before) => ({
        ...next,
        investigation: { ...next.investigation, effort: before.investigation.effort },
      }),
    },
    ...(jevKey.state === 'set'
      ? [
          {
            id: 'layers.jev',
            label: 'Jev looks at ferrets that look stuck',
            was: onOff(config.layers.jev),
            becomes: 'on',
            why: `Your key is stored. It stops at ${dollars(config.caps.jevUsdPerDay)} a day.`,
            apply: (next: WardenConfig): WardenConfig => ({ ...next, layers: { ...next.layers, jev: true } }),
            holds: (next: WardenConfig): boolean => next.layers.jev,
            restore: (next: WardenConfig, before: WardenConfig): WardenConfig => ({
              ...next,
              layers: { ...next.layers, jev: before.layers.jev },
            }),
          },
        ]
      : []),
  ];
  return rows.filter(row => row.was !== row.becomes);
}

/** "Off now, on after Save": the value the machine has, and the one it gets. */
export const rowNowAndAfter = (row: RecommendedRow): string => `${cap(row.was)} now, ${row.becomes} after Save.`;

/** The one line the button adds when Jev cannot be filled in, and which thing is missing. Nothing when Jev is on or offered. */
export function jevNeedsKeyLine(jevKey: JevKeyStatus, jevOn = false): string | undefined {
  if (jevOn) return undefined;
  switch (jevKey.state) {
    case 'missing':
      return 'Jev is not filled in: it needs a key from you.';
    case 'not_named':
      return 'Jev is not filled in: a key is stored, but the Warden does not use it yet. Press “Use stored key” above first.';
    case 'unknown':
      return 'Jev is not filled in: its key could not be checked just now.';
    default:
      return undefined;
  }
}

/**
 * What the Save changes, one line each: the sentences of `wardenLoosens()` (the ones the daemon holds for the owner), then the
 * rest of what the button or the person changed, then the logins. Empty when nothing changes.
 */
export function savePlan(
  saved: WardenConfig,
  draft: WardenConfig,
  patch: WardenConfigPatch,
  marks: readonly LoginMark[],
  change: WardenAutoMoveLogins | undefined,
): readonly string[] {
  const lines: string[] = [...wardenLoosens(saved as never, draft as never)];
  if (draft.investigation.effort !== saved.investigation.effort)
    lines.push(
      `The investigation thinks ${draft.investigation.effort === 'low' ? 'less' : 'differently'}: ${draft.investigation.effort} instead of ${saved.investigation.effort}.`,
    );
  if (change !== undefined) {
    if (change.allow.length > 0)
      lines.push(`Ferrets may move by themselves between logins: ${markNames(marks, change.allow)} switched on.`);
    if (change.stop.length > 0)
      lines.push(`Ferrets no longer move by themselves for: ${markNames(marks, change.stop)}.`);
  }
  const keys = Object.keys(patch).filter(key => key !== 'layers' && key !== 'investigation');
  if (keys.length > 0 && lines.length > 0) lines.push('Other settings on this page are saved too.');
  return lines;
}
