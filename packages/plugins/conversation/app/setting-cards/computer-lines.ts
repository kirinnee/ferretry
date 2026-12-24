/**
 * WHAT A FERRET CHANGED ON THE COMPUTER with `fy setting set`, as a card may say it. The command's words are checked
 * against this app's own list, as for a device's setting. What the command printed gives one thing more, the value before
 * (`settingAnswersIn`), and that is A CLAIM: it is taken only for a setting the command names, only when the setting takes
 * such a value, and it is shown as what the person's press would write. The value NOW is read from the file. Pure.
 */
import type { SettingHere } from '@ferretry/app';
import {
  readSettingRequests,
  type SettableDecl,
  settingAnswersIn,
  settingInFile,
  type SettingRequest,
} from '@ferretry/kernel/manifest';
import { fyCommandsOf } from '../chat/fy-commands.ts';
import type { ToolCall, TranscriptEntry } from '../chat/transcript-entries.ts';

export interface ChangedSetting {
  readonly here: SettingHere;
  readonly value: string;
  /** What was there before: `null` when the key was not in the file, `undefined` when nobody here knows. */
  readonly old: string | null | undefined;
}

/** What one command changed: settings of one file, written together. */
export interface ComputerChange {
  readonly key: string;
  readonly file: string;
  readonly settings: readonly ChangedSetting[];
}

const takes = (decl: SettableDecl, word: string): boolean => {
  const read = readSettingRequests([decl.name, word], [decl]);
  const change = read.ok ? read.requests[0]?.change : undefined;
  return change?.kind === 'value' && change.value === word;
};

const printedBy = ({ result }: ToolCall): { readonly text: string; readonly cut: boolean } => ({
  text: result?.text ?? (typeof result?.content === 'string' ? result.content : ''),
  cut: typeof result?.['omitted'] === 'number' && result['omitted'] > 0,
});

const changedOf = (
  { decl, change }: SettingRequest,
  here: SettingHere,
  printed: ReturnType<typeof printedBy>,
): ChangedSetting | undefined => {
  const answer = settingAnswersIn(printed.text).find(each => each.name === decl.name);
  const asked = change.kind === 'value' ? change.value : undefined;
  if (answer === undefined) return printed.cut && asked !== undefined ? { here, value: asked, old: undefined } : undefined;
  const value = asked ?? answer.value;
  // An answer to another request, or to none: nothing it says is used.
  if (value === undefined || (answer.value !== undefined && answer.value !== value) || !takes(decl, value))
    return undefined;
  return { here, value, old: answer.old === null || takes(decl, answer.old) ? answer.old : undefined };
};

/** What the commands of a row changed on the computer, in order. */
export function computerChanges(
  entry: Pick<TranscriptEntry, 'kind' | 'sent' | 'tools'>,
  settings: readonly SettingHere[],
): readonly ComputerChange[] {
  if (entry.kind !== 'tool' || entry.sent !== undefined) return [];
  const own = settings.filter(here => here.decl.stored !== undefined);
  return (entry.tools ?? []).flatMap(call =>
    fyCommandsOf(call, 'fy').flatMap((command): readonly ComputerChange[] => {
      if (command.words[0] !== 'setting' || command.state === 'running' || (command.alone && command.state === 'failed'))
        return [];
      const read = readSettingRequests(
        command.words.slice(2),
        own.map(here => here.decl),
      );
      if (!read.ok) return [];
      const file = read.requests[0]?.decl.stored?.file;
      if (file === undefined || read.requests.some(({ decl }) => decl.stored?.file !== file)) return [];
      const printed = printedBy(call);
      const changed = read.requests.flatMap(request => {
        const here = own.find(each => each.decl === request.decl);
        return here === undefined ? [] : (changedOf(request, here, printed) ?? []);
      });
      return changed.length === 0 ? [] : [{ key: command.key, file, settings: changed }];
    }),
  );
}

/** The file as this device read it. */
export interface ReadFile {
  readonly root: unknown;
  /** `pending`: a change of it waits for the owner, and is what the text says. `invalid`: its last good version counts. */
  readonly state: string;
}

export type ChangedState =
  /** The ferret's value is in the file. */
  | 'applied'
  /** The file holds what was there before. */
  | 'back'
  /** Something else is there now. */
  | 'other';

export const stateOfChange = (
  { here: { decl }, value, old }: ChangedSetting,
  { root }: ReadFile,
): { readonly state: ChangedState; readonly now: string | undefined } => {
  const { value: now, absent } = settingInFile(decl, root);
  if (now === value) return { state: 'applied', now };
  return { state: old !== undefined && (old === null ? absent : now === old) ? 'back' : 'other', now };
};
