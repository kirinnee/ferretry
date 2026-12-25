/**
 * The switches "Logins ferrets may move between by themselves" and the button "Fill in the recommended values", as pure
 * functions: no state, no daemon. Names only. The form only DRAWS what these say; one Save sends it all (`autoMoveLogins`
 * beside the settings patch).
 */

import { dollars, MAY_ACT_ALONE_WORDS } from '../../../contract/held-words.ts';
import { type OnePressReport, onePressSentence, type WardenAutoMoveLogins } from '../../../contract/one-press.ts';
import { wardenLoosens } from '../../../contract/wire.ts';
import type { LoginMark } from '../../lib/login-marks.ts';
import type { WardenConfig } from '../../wire.ts';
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

/** What the AI investigation may do by itself, with the values as the page has them (a failover is only ASKED of the owner). */
function investigationActs(config: WardenConfig): string {
  const acts = [
    config.mayActAlone.nudge ? 'nudge' : '',
    config.mayActAlone.resume ? 'resume' : '',
    config.mayActAlone.restart ? 'restart' : '',
  ].filter(act => act !== '');
  const list =
    acts.length === 1 ? (acts[0] ?? '') : `${acts.slice(0, -1).join(', ')} or ${acts[acts.length - 1] ?? ''}`;
  const move = config.mayActAlone.failover ? 'ask you to move it to another login' : '';
  if (acts.length === 0 && move === '') return 'It only tells you what it found.';
  const what =
    acts.length === 0 ? `It may then ${move}` : `It may then ${list} a ferret${move === '' ? '' : `, or ${move}`}`;
  return `${what}, as set under “May act alone”.`;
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

type Leaves = Readonly<Record<string, unknown>>;

/** Every leaf of a configuration by its dotted path; an array is ONE leaf. */
function leavesOf(value: unknown, prefix = '', into: Record<string, unknown> = {}): Leaves {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, inner] of Object.entries(value)) leavesOf(inner, prefix === '' ? key : `${prefix}.${key}`, into);
  } else into[prefix] = value;
  return into;
}

/** A copy of `config` with ONE leaf (by dotted path) taken from `from`. */
function withLeaf(config: WardenConfig, path: string, from: Leaves): WardenConfig {
  const copy = structuredClone(config) as Record<string, unknown>;
  const keys = path.split('.');
  let at = copy;
  for (const key of keys.slice(0, -1)) {
    const next = (at[key] ?? {}) as Record<string, unknown>;
    at[key] = next;
    at = next;
  }
  at[keys[keys.length - 1] ?? path] = from[path];
  return copy as unknown as WardenConfig;
}

const EFFORT_RANK: Readonly<Record<string, number>> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const wordsOf = (path: string): string =>
  path
    .split('.')
    .map(part => part.replace(/([A-Z])/g, ' $1').toLowerCase())
    .join(' › ');
const show = (value: unknown): string =>
  typeof value === 'boolean' ? (value ? 'on' : 'off') : typeof value === 'string' ? value : JSON.stringify(value);

/** The line of ONE changed leaf that does not loosen anything by itself (`wardenLoosens()` said nothing for it). */
function leafLine(path: string, was: unknown, now: unknown): string {
  if (path === 'enabled' && now === false) return 'The Warden is switched off.';
  if (path === 'layers.llm' && now === false) return 'The AI investigation is switched off.';
  if (path === 'layers.jev' && now === false) return 'Jev is switched off.';
  if (path === 'accounts') {
    const names = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.map(item => String((item as { agent?: unknown }).agent ?? '')).filter(name => name !== '')
        : [];
    const gone = names(was).filter(name => !names(now).includes(name));
    const added = names(now).filter(name => !names(was).includes(name));
    if (gone.length > 0 && added.length === 0) return `Investigations no longer run on: ${gone.join(', ')}.`;
    if (added.length > 0 && gone.length === 0) return `Investigations may also run on: ${added.join(', ')}.`;
    return `Investigations run on: ${names(now).join(', ') || 'no login'} (was ${names(was).join(', ') || 'no login'}).`;
  }
  if (path === 'caps.jevUsdPerDay') return `Jev stops at ${dollars(Number(now))} a day (was ${dollars(Number(was))}).`;
  if (path === 'caps.investigationUsdPerDay')
    return `No new investigation starts after ${dollars(Number(now))} in a day (was ${dollars(Number(was))}).`;
  if (path === 'investigation.effort')
    return `The investigation thinks ${(EFFORT_RANK[String(now)] ?? 0) < (EFFORT_RANK[String(was)] ?? 0) ? 'less' : 'harder'}: ${show(now)} instead of ${show(was)}.`;
  const act = path.startsWith('mayActAlone.')
    ? (path.slice('mayActAlone.'.length) as keyof typeof MAY_ACT_ALONE_WORDS)
    : undefined;
  if (act !== undefined && now === false && act in MAY_ACT_ALONE_WORDS)
    return `Switched off: ${MAY_ACT_ALONE_WORDS[act]}.`;
  return `${cap(wordsOf(path))}: ${show(now)} (was ${show(was)}).`;
}

/** The daemon's sentences for a change; a page still being typed (a value out of range) says none, and the line is the leaf's own. */
function loosenSentences(saved: WardenConfig, draft: WardenConfig): readonly string[] {
  try {
    return wardenLoosens(saved as never, draft as never);
  } catch {
    return [];
  }
}

/**
 * What the Save changes, ONE LINE PER CHANGED LEAF, so the count is true: a leaf whose change alone gives a sentence in
 * `wardenLoosens()` has that sentence, every other leaf its own; then the logins. Empty when nothing changes.
 */
export function savePlan(
  saved: WardenConfig,
  draft: WardenConfig,
  marks: readonly LoginMark[],
  change: WardenAutoMoveLogins | undefined,
): readonly string[] {
  const was = leavesOf(saved);
  const now = leavesOf(draft);
  const lines = new Set<string>();
  for (const path of Object.keys(now)) {
    if (JSON.stringify(was[path]) === JSON.stringify(now[path])) continue;
    // Everything as it WILL be, only this leaf as it was: a sentence that names a second value (Jev's amount) names the new one.
    const loosens = loosenSentences(withLeaf(draft, path, was), draft);
    if (loosens.length > 0) for (const sentence of loosens) lines.add(sentence);
    else lines.add(leafLine(path, was[path], now[path]));
  }
  // Whatever the daemon will hold for the owner is in the list whole, even a sentence that only the leaves TOGETHER give.
  for (const sentence of loosenSentences(saved, draft)) lines.add(sentence);
  if (change !== undefined) {
    if (change.allow.length > 0)
      lines.add(`Ferrets may move by themselves between logins: ${markNames(marks, change.allow)} switched on.`);
    if (change.stop.length > 0)
      lines.add(`Ferrets no longer move by themselves for: ${markNames(marks, change.stop)}.`);
  }
  return [...lines];
}

/** Whether this Save loosens something (a setting the daemon holds for the owner, or a login given the mark): the passkey is asked. */
export const saveLoosens = (
  saved: WardenConfig,
  draft: WardenConfig,
  change: WardenAutoMoveLogins | undefined,
): boolean => (change?.allow.length ?? 0) > 0 || loosenSentences(saved, draft).length > 0;
