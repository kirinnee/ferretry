/**
 * WHAT A SETTING CARD SAYS, one line per setting, worked out from three things and no more: the words of the ferret's
 * command (checked again against this app's own list), what this device holds now, and what its person kept before
 * (`kept-changes.ts`). What the command printed is never read. Pure.
 */
import type { SettingBinding, SettingHere } from '@ferretry/app';
import { readSettingRequests, type SettingRequest, steppedValue, valueLabel } from '@ferretry/kernel/manifest';
import type { ConversationRowFyCommand } from '../../contract/index.ts';
import type { KeptChange } from './kept-changes.ts';

/** A setting a command asked for, and the card it belongs to. */
export interface AskedSetting {
  /** What a press is remembered by ({@link cardKey}). */
  readonly card: string;
  readonly here: SettingHere;
  readonly change: SettingRequest['change'];
}

type LineState =
  /** Waits for the person: `target` differs from what the device holds. */
  | { readonly kind: 'offer'; readonly now: string; readonly target: string }
  /** The device holds it already; `end`: a step that has nowhere further to go. */
  | { readonly kind: 'already'; readonly now: string; readonly target: string; readonly end: boolean }
  /** Pressed here, and still so. */
  | { readonly kind: 'kept'; readonly now: string; readonly record: KeptChange }
  /** Pressed here, and changed again since by something else: there is nothing left to undo. */
  | { readonly kind: 'changed'; readonly now: string }
  /** The device is still finding out what names it has. */
  | { readonly kind: 'looking' }
  /** The device has no value by that name. */
  | { readonly kind: 'unknown' }
  /** The plugin that owns it is not running here. */
  | { readonly kind: 'off' };

export interface CardLine {
  readonly asked: AskedSetting;
  readonly state: LineState;
}

/**
 * A command's own name in the record. Its harness id and its time name it in every chat that holds it, so a request pressed
 * once is not offered again, one step further, in a copy of that chat. Without a time it is named within its ferret.
 */
const cardKey = (ferret: string, { key, ts }: ConversationRowFyCommand): string =>
  ts === undefined ? `${ferret}/${key}` : `${key}@${ts}`;

/**
 * What a row's commands ask for. A command `fy` refused (it was alone and failed) asks for nothing, one still running waits
 * for its end, and one this app cannot read whole asks for nothing, as `fy` did. The last word on a setting wins.
 */
export function askedSettings(
  commands: readonly ConversationRowFyCommand[],
  settings: readonly SettingHere[],
  ferret: string,
): readonly AskedSetting[] {
  const asked = new Map<string, AskedSetting>();
  for (const command of commands) {
    if (command.words[0] !== 'setting' || command.words[1] !== 'set') continue;
    if (command.state === 'running' || (command.alone && command.state === 'failed')) continue;
    const read = readSettingRequests(
      command.words.slice(2),
      settings.map(here => here.decl),
    );
    if (!read.ok) continue;
    for (const { decl, change } of read.requests) {
      const here = settings.find(each => each.decl === decl);
      if (here !== undefined) asked.set(decl.name, { card: cardKey(ferret, command), here, change });
    }
  }
  return [...asked.values()];
}

const targetOf = ({ here, change }: AskedSetting, now: string): string | undefined => {
  if (change.kind === 'value') {
    const resolve = here.binding?.resolve;
    return resolve === undefined ? change.value : resolve(change.value);
  }
  const { value } = here.decl;
  return value.kind === 'number' || value.kind === 'choice' ? steppedValue(value, now, change.by) : undefined;
};

/** Everything of the device a line is drawn from, as one comparable string: a card draws again when it differs. */
export const deviceState = (asked: readonly AskedSetting[]): string =>
  JSON.stringify(
    asked.map(each => {
      const { binding } = each.here;
      if (binding === undefined) return null;
      const now = binding.read();
      return [now, binding.ready?.() ?? true, targetOf(each, now) ?? null];
    }),
  );

/** The value as the press saw it; a note this device cannot read (browser storage can hold anything) is not a reason to fail the row. */
function ownValue(binding: SettingBinding, mark: string, now: string): string {
  try {
    return binding.readAt?.(mark) ?? now;
  } catch {
    return now;
  }
}

/** `picked`: the value the person moved the card to with − and +, before pressing. */
export function lineOf(asked: AskedSetting, record: KeptChange | undefined, picked: string | undefined): CardLine {
  const { binding } = asked.here;
  const say = (state: LineState): CardLine => ({ asked, state });
  if (binding === undefined) return say({ kind: 'off' });
  const now = binding.read();
  if (record !== undefined && record.undone !== true) {
    // What the press changed, seen as it saw it: a window turned to another width since does not make it another's.
    const own = record.mark === undefined ? now : ownValue(binding, record.mark, now);
    return say(record.value === own ? { kind: 'kept', now: own, record } : { kind: 'changed', now });
  }
  // Once pressed, the value is the pressed one for good: "one step slower" is a step from the value it was asked at.
  const target = picked ?? record?.value ?? targetOf(asked, now);
  if (target === undefined) return say({ kind: binding.ready?.() === false ? 'looking' : 'unknown' });
  return say(
    target === now
      ? { kind: 'already', now, target, end: asked.change.kind === 'step' && picked === undefined }
      : { kind: 'offer', now, target },
  );
}

/** A value of this setting as a person reads it. */
export const shown = ({ decl, binding }: SettingHere, value: string): string =>
  binding?.label === undefined ? valueLabel(decl, value) : binding.label(value);

/** One − or + press from `target`, or `undefined` for a setting that has no order. */
export const movedBy = ({ decl }: SettingHere, target: string, direction: -1 | 1): string | undefined => {
  const { value } = decl;
  if (value.kind === 'number') return steppedValue(value, target, direction * value.step);
  return value.kind === 'choice' && value.more !== undefined ? steppedValue(value, target, direction) : undefined;
};

/** Writes every offered line, or none: a line that fails puts back the ones already written, and its words are thrown. */
export function keepLines(lines: readonly CardLine[], at: number): readonly KeptChange[] {
  const done: { readonly change: KeptChange; readonly line: CardLine }[] = [];
  for (const line of lines) {
    const { here, card } = line.asked;
    if (line.state.kind !== 'offer' || here.binding === undefined) continue;
    const { target } = line.state;
    const mark = here.binding.mark?.();
    const change: KeptChange = {
      card,
      name: here.decl.name,
      old: here.binding.read(),
      value: target,
      ...(mark === undefined ? {} : { mark }),
      at,
    };
    done.push({ change, line });
    try {
      here.binding.write(target);
      if (here.binding.read() !== target) throw new Error('this device did not take it');
    } catch (error) {
      const stuck = done.filter(each => !isPutBack(each.line.asked.here, each.change));
      const why = error instanceof Error ? error.message : 'this device did not take it';
      const left = stuck.map(each => each.line.asked.here.decl.title).join(', ');
      throw new Error(
        `${left === '' ? 'Nothing was changed.' : `Look at ${left} in Settings: it could not be put back.`} ${here.decl.title}: ${why}.`,
      );
    }
  }
  return done.map(each => each.change);
}

/** Whether every one of these lines could also be kept for every device (the layout's). */
export const keepsEverywhere = (lines: readonly CardLine[]): boolean =>
  lines.length > 0 && lines.every(line => line.asked.here.binding?.everywhere?.available() === true);

/**
 * Keeps every offered line on the machine for every device, one after the other: each is a write to the machine, so each can
 * be refused. A line that fails puts back the ones already kept (the failed one changed nothing) and says which.
 */
export async function keepEverywhere(lines: readonly CardLine[], at: number): Promise<readonly KeptChange[]> {
  const done: { readonly change: KeptChange; readonly line: CardLine }[] = [];
  for (const line of lines) {
    const { here, card } = line.asked;
    const { binding } = here;
    if (line.state.kind !== 'offer' || binding?.everywhere === undefined) continue;
    const { target } = line.state;
    const old = binding.read();
    try {
      const mark = await binding.everywhere.write(target);
      done.push({ line, change: { card, name: here.decl.name, old, value: target, mark, scope: 'everywhere', at } });
    } catch (error) {
      const stuck: string[] = [];
      for (const each of [...done].reverse()) {
        try {
          await putBackEverywhere(each.line.asked.here, each.change);
        } catch {
          stuck.push(each.line.asked.here.decl.title);
        }
      }
      const why = error instanceof Error ? error.message : 'the machine did not take it';
      // A write whose answer was lost may have been kept: that is said as it is, never as "nothing was changed".
      const unsure = error instanceof Error && (error as { maybeKept?: unknown }).maybeKept === true;
      throw new Error(
        `${unsure ? '' : stuck.length === 0 ? 'Nothing was changed. ' : `Look at ${stuck.join(', ')} in Settings: it could not be put back. `}${here.decl.title}: ${why}`,
      );
    }
  }
  return done.map(each => each.change);
}

/** Puts back a line kept for every device, here and on the machine; throws a sentence, and puts nothing back, when it was changed since. */
export async function putBackEverywhere({ binding }: SettingHere, change: KeptChange): Promise<void> {
  if (binding?.everywhere === undefined) return;
  await binding.everywhere.undo(change.mark ?? '', change.value);
}

/** Puts back exactly what the device held before the press. */
export function putBack({ binding }: SettingHere, change: KeptChange): void {
  if (binding === undefined) return;
  if (change.mark !== undefined && binding.restore !== undefined) binding.restore(change.mark);
  else binding.write(change.old);
}

/** Puts a failed press back; whether the device holds the old value again (a store that refuses writes may hold it still). */
const isPutBack = (here: SettingHere, change: KeptChange): boolean => {
  try {
    putBack(here, change);
  } catch {
    // The value itself is the answer.
  }
  return here.binding?.read() === change.old;
};
