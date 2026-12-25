/**
 * What pressing a switch in Settings › Plugins means, as plain values: the answer to `POST /v1/plugins/switch` in words,
 * the one confirm step a switch that takes others along asks for, and the state of "Restart to apply" from the press to
 * "Applied". Pure: the screen draws it, the daemon is only ever asked by the screen.
 */
import { z } from 'zod';
import { PLUGIN_SWITCH_NEEDS_CONFIRM, type PluginSwitchAnswer } from '../../../contract/plugin-switch.ts';
import { reasonOf } from '../../lib/client.ts';

export type Direction = 'on' | 'off';

/** The titles of `ids`, then "A", "A and B" or "A, B and C"; an id nobody knows is said by id. */
export function titleList(ids: readonly string[], titleOf: (id: string) => string): string {
  const titles = ids.map(titleOf);
  return titles.length < 2
    ? (titles[0] ?? '')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1] ?? ''}`;
}

// ─── the confirm step ───────────────────────────────────────────────────────────────────────────────────────────────

/** A switch the machine would not do alone: it takes others with it, and the person has not said so yet. */
export interface NeedsConfirm {
  readonly plugin: string;
  readonly to: Direction;
  /** The machine's own sentence, with the names in it. */
  readonly sentence: string;
  /** The plugins it takes along. */
  readonly ids: readonly string[];
}

const NeedsConfirmBodySchema = z.looseObject({
  error: z.string().min(1),
  code: z.enum([PLUGIN_SWITCH_NEEDS_CONFIRM['needed-by'], PLUGIN_SWITCH_NEEDS_CONFIRM['needs-off']]),
  ids: z.array(z.string().min(1)).min(1),
});

/** The confirm a refused switch asks for, or `undefined` when the refusal is something else. */
export function needsConfirmOf(plugin: string, to: Direction, failure: unknown): NeedsConfirm | undefined {
  const status = (failure as { readonly status?: unknown } | null)?.status;
  const parsed = NeedsConfirmBodySchema.safeParse((failure as { readonly body?: unknown } | null)?.body);
  if (status !== 409 || !parsed.success) return undefined;
  return { plugin, to, sentence: parsed.data.error, ids: parsed.data.ids };
}

/** The question over the confirm step: "Turn off Speaker and Voice?" — the plugin and what goes with it. */
export const confirmQuestion = (confirm: NeedsConfirm, titleOf: (id: string) => string): string =>
  `Turn ${confirm.to} ${titleList([confirm.plugin, ...confirm.ids], titleOf)}?`;

/**
 * The sentence under the question, made from the SAME names as the question, the button and the rows' "Needed by" line (the
 * app's own titles), not from the machine's sentence, whose names come from another table.
 */
export const confirmBody = (confirm: NeedsConfirm, titleOf: (id: string) => string): string => {
  const plugin = titleOf(confirm.plugin);
  const others = titleList(confirm.ids, titleOf);
  return confirm.to === 'off'
    ? `${plugin} is needed by ${others}. Turning it off turns ${others} off too.`
    : `${plugin} needs ${others}. Turning it on turns ${others} on too.`;
};

/** The label of the button that says yes: the same set as the question. */
export const confirmAnswer = (confirm: NeedsConfirm, titleOf: (id: string) => string): string =>
  `Turn ${confirm.to} ${titleList([confirm.plugin, ...confirm.ids], titleOf)}`;

/** The body that re-sends the switch once the person has said yes. */
export const confirmedBody = (confirm: NeedsConfirm): Readonly<Record<string, unknown>> => ({
  id: confirm.plugin,
  to: confirm.to,
  ...(confirm.to === 'off' ? { withDependents: true } : { withNeeds: true }),
});

// ─── what the answer says ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * What waits in `plugins.yaml` for the person's confirmation: the WHOLE waiting text, not one plugin's switch, because
 * confirming puts all of it into effect. Named by the etag that was read, so a yes never lands on a text nobody saw.
 */
export interface HeldSwitches {
  readonly etag: string | undefined;
  readonly changes: readonly string[];
  /** The daemon's own sentence on who made it; absent until the machine was asked. */
  readonly madeBy?: string;
}

/** The head of the panel that shows what waits, and what a yes means. */
export const HELD_HEAD = 'Waiting for your confirmation';
export const HELD_REST = 'None of this is in effect yet. Confirm puts all of it into effect:';

/**
 * The words for a switch the machine did not make. A passkey that was not given is not a fault: nothing was written, and a
 * device that has none is told the way at the computer.
 */
export function switchRefusal(plugin: string, to: Direction, title: string, failure: unknown): string {
  const { code } = (failure ?? {}) as { readonly code?: unknown };
  return code === 'grant_step_up_required'
    ? `Nothing was changed. Turning ${title} ${to} needs your passkey: press the switch again. On a device with no passkey, run this on the computer: fy plugin ${to} ${plugin}`
    : reasonOf(failure);
}

/** The line under a refusal the screen has no special words for: the machine's own sentence, or this. */
const NO_ANSWER = 'This machine did not answer.';

/** The restart-by-hand sentence, for a machine whose Updates plugin is off or out of reach. */
const RESTART_BY_HAND = 'Restart it on the machine: fy daemon restart';

/**
 * The words for a refused restart: the machine's own sentence when it gave one for this case (it says how to restart by
 * hand), the by-hand line when Updates is off or the route is not there, else whatever the failure said.
 */
export function restartRefusal(failure: unknown): string {
  const { status, code, message } = (failure ?? {}) as {
    readonly status?: unknown;
    readonly code?: unknown;
    readonly message?: unknown;
  };
  if (code === 'daemon_restart_unavailable' && typeof message === 'string' && message.trim() !== '') return message;
  if (code === 'plugin_paused' || status === 404) return RESTART_BY_HAND;
  return typeof message === 'string' && message.trim() !== '' ? message : NO_ANSWER;
}

// ─── restart to apply ───────────────────────────────────────────────────────────────────────────────────────────────

type Phase = 'idle' | 'restarting' | 'applied';

/** What waits for a restart, and where the restart stands. */
export interface SwitchState {
  /** Plugins whose switch is written but not running yet: id → what the machine will do with it. */
  readonly waiting: Readonly<Record<string, Direction>>;
  /** Those of `waiting` a press on this page asked for: a restart waits for these, never for what only the file says. */
  readonly pressed?: readonly string[];
  /** What a restart did not bring (a plugin that failed to start): not offered again by the file's word alone. */
  readonly missed?: Readonly<Record<string, Direction>>;
  /** What waits in the file for the person's confirmation. */
  readonly held?: HeldSwitches | undefined;
  readonly phase: Phase;
}

export const FRESH: SwitchState = { waiting: {}, phase: 'idle' };

export type Action =
  | { readonly kind: 'answered'; readonly plugin: string; readonly answer: PluginSwitchAnswer }
  | { readonly kind: 'restarting' }
  | { readonly kind: 'restart-refused' }
  | { readonly kind: 'running'; readonly running: ReadonlyMap<string, boolean> }
  /** What the file says, read again: `says` is absent while something waits in it (its text is then not in effect). */
  | {
      readonly kind: 'file';
      readonly held?: HeldSwitches;
      readonly says?: ReadonlyMap<string, Direction>;
      readonly running: ReadonlyMap<string, boolean>;
    }
  | { readonly kind: 'dismissed' };

const without = <T>(record: Readonly<Record<string, T>>, ids: readonly string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([id]) => !ids.includes(id)));

/** The next state: a pure step. */
export function step(state: SwitchState, action: Action): SwitchState {
  switch (action.kind) {
    case 'answered': {
      const { answer } = action;
      if (answer.outcome === 'pending') return { ...state, held: { etag: answer.etag, changes: answer.changes ?? [] } };
      // Written and in effect: then nothing waits in the file any more. "Unchanged" says nothing about what else waits.
      const held = answer.outcome === 'applied' ? undefined : state.held;
      // Whatever it was before, the file says something new about these: they wait only if the machine differs.
      const waiting = answer.restartNeeded
        ? { ...without(state.waiting, answer.shown), ...Object.fromEntries(answer.shown.map(id => [id, answer.to])) }
        : without(state.waiting, answer.shown);
      const others = (state.pressed ?? []).filter(id => !answer.shown.includes(id));
      return {
        waiting,
        pressed: answer.restartNeeded ? [...others, ...answer.shown] : others,
        missed: without(state.missed ?? {}, answer.shown),
        held,
        phase: state.phase === 'applied' ? 'idle' : state.phase,
      };
    }
    case 'restarting':
      return { ...state, phase: 'restarting' };
    case 'restart-refused':
      return { ...state, phase: 'idle' };
    case 'running': {
      const entries = Object.entries(state.waiting);
      const runs = ([id, to]: readonly [string, Direction]): boolean => action.running.get(id) === (to === 'on');
      const rest = { pressed: [], waiting: {} };
      if (state.phase !== 'restarting')
        return entries.length > 0 && entries.every(runs) ? { ...state, ...rest } : state;
      // The restart did what was pressed. With nothing pressed (a yes given elsewhere), the first change that shows it is
      // the sign that the machine came back: another plugin the file names may have failed to start, and never comes.
      const own = entries.filter(([id]) => state.pressed?.includes(id) === true);
      const done = own.length > 0 ? own.every(runs) : entries.length === 0 || entries.some(runs);
      if (!done) return state;
      return { ...state, ...rest, missed: Object.fromEntries(entries.filter(entry => !runs(entry))), phase: 'applied' };
    }
    case 'file': {
      // A restart is on: what it waits for was settled when it was pressed.
      if (action.says === undefined || state.phase === 'restarting') return { ...state, held: action.held };
      const waiting: Record<string, Direction> = { ...state.waiting };
      for (const [id, to] of action.says) {
        const running = action.running.get(id);
        if (running === undefined) continue;
        if (running === (to === 'on') || state.missed?.[id] === to) delete waiting[id];
        else waiting[id] = to;
      }
      const phase = state.phase === 'applied' && Object.keys(waiting).length > 0 ? 'idle' : state.phase;
      return { ...state, waiting, held: action.held, phase };
    }
    case 'dismissed':
      return state.phase === 'applied' ? { ...state, phase: 'idle' } : state;
  }
}

/** One banner for the screen. */
export type Banner =
  | { readonly kind: 'none' }
  | { readonly kind: 'restart'; readonly starts: readonly string[]; readonly stops: readonly string[] }
  | { readonly kind: 'restarting'; readonly starts: readonly string[]; readonly stops: readonly string[] }
  | { readonly kind: 'applied' };

export function bannerOf(state: SwitchState): Banner {
  const entries = Object.entries(state.waiting);
  const starts = entries.filter(([, to]) => to === 'on').map(([id]) => id);
  const stops = entries.filter(([, to]) => to === 'off').map(([id]) => id);
  if (state.phase === 'restarting') return { kind: 'restarting', starts, stops };
  if (state.phase === 'applied') return { kind: 'applied' };
  return entries.length === 0 ? { kind: 'none' } : { kind: 'restart', starts, stops };
}

/** "Starts: Speaker. Stops: Voice." — what the restart will do, in the owner's words. */
export function restartWords(
  banner: { readonly starts: readonly string[]; readonly stops: readonly string[] },
  titleOf: (id: string) => string,
): string {
  const parts = [
    banner.starts.length === 0 ? '' : `Starts: ${titleList(banner.starts, titleOf)}.`,
    banner.stops.length === 0 ? '' : `Stops: ${titleList(banner.stops, titleOf)}.`,
  ].filter(part => part !== '');
  return parts.join(' ');
}

/** The state a row's switch shows: what is waiting for a restart, else what the machine runs now. */
export const targetOf = (state: SwitchState, id: string, running: boolean): boolean =>
  state.waiting[id] === undefined ? running : state.waiting[id] === 'on';

/** The small line under a row that is on its way: what it is now and what the restart does. */
export function wayWords(state: SwitchState, id: string, running: boolean): string | undefined {
  const to = state.waiting[id];
  if (to === undefined) return undefined;
  return `${running ? 'On' : 'Off'} now. Turns ${to} after the restart.`;
}
