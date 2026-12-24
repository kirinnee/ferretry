/**
 * WHAT A FERRET CHANGED ON THE COMPUTER with `fy setting set`, as a card may say it. The command's words are checked
 * against this app's own list, as for a device's setting. What the command printed gives one thing more, the value before
 * (`settingAnswersIn`), and that is A CLAIM: it is taken only for a setting the command names, only when the setting takes
 * such a value, and it is shown as what the person's press would write. The value NOW is read from the file. Pure.
 *
 * A COMMAND THIS APP CAN NOT READ (its value came from `$(cat …)`, or it ran inside a script file) changed the setting all
 * the same, and a person must see that and be able to undo it. Then the printed line alone says so ({@link ComputerChange.told}).
 */
import type { SettingHere } from '@ferretry/app';
import {
  readSettingRequests,
  type SettableDecl,
  settingAnswersIn,
  settingInFile,
  settingMark,
  type SettingRequest,
} from '@ferretry/kernel/manifest';
import { fyCommandsOf } from '../chat/fy-commands.ts';
import { shellCommandOf } from '../chat/peer-delivery.ts';
import type { ToolCall, TranscriptEntry } from '../chat/transcript-entries.ts';

export interface ChangedSetting {
  readonly here: SettingHere;
  /** What the ferret set; `undefined` for a text only the printed line told of, which gives its `mark`, and for a key it took out. */
  readonly value: string | undefined;
  readonly mark?: string;
  /** The ferret took the key out, and a file without it means no fixed value. */
  readonly gone?: true;
  /** What was there before: `null` when the key was not in the file, `undefined` when nobody here knows. */
  readonly old: string | null | undefined;
}

/** What one command changed: settings of one file, written together. */
export interface ComputerChange {
  readonly key: string;
  readonly file: string;
  readonly settings: readonly ChangedSetting[];
  /** Nothing but printed text says so: it counts only when the file holds what the line says (`computer-card.tsx`). */
  readonly told?: true;
  /** The daemon found the change in the file: an editor's save, by nobody it can name. */
  readonly found?: true;
}

export const takesWord = (decl: SettableDecl, word: string): boolean => {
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
  if (answer === undefined)
    return printed.cut && asked !== undefined ? { here, value: asked, old: undefined } : undefined;
  const value = asked ?? answer.value;
  // An answer to another request, or to none: nothing it says is used.
  if (value === undefined || (answer.value !== undefined && answer.value !== value) || !takesWord(decl, value))
    return undefined;
  return { here, value, old: answer.old === null || takesWord(decl, answer.old) ? answer.old : undefined };
};

/** The changes that only the printed lines of `call` tell of; `named` are the settings its readable commands named. */
const toldChanges = (
  call: ToolCall,
  own: readonly SettingHere[],
  named: ReadonlySet<string>,
): readonly ComputerChange[] => {
  if (call.orphanResult === true || shellCommandOf(call) === undefined) return [];
  const files = new Map<string, ChangedSetting[]>();
  for (const { name, old, value, mark } of settingAnswersIn(printedBy(call).text)) {
    const here = own.find(each => each.decl.name === name);
    const file = here?.decl.stored?.file;
    if (here === undefined || file === undefined || named.has(name)) continue;
    if (value === undefined ? mark === undefined : !takesWord(here.decl, value)) continue;
    // With nothing to go back to, there is nothing this line could add to what Settings says.
    if (old !== null && !takesWord(here.decl, old)) continue;
    files.set(file, [...(files.get(file) ?? []), { here, value, old, ...(mark === undefined ? {} : { mark }) }]);
  }
  return [...files].map(([file, settings]) => ({
    key: `${call.callId ?? call.key}#told:${file}`,
    file,
    settings,
    told: true,
  }));
};

/** Whether a call of this row printed the line of a changed setting, however its command was written. */
export const saysAChange = (entry: Pick<TranscriptEntry, 'kind' | 'sent' | 'tools'>): boolean =>
  entry.kind === 'tool' &&
  entry.sent === undefined &&
  (entry.tools ?? []).some(call => settingAnswersIn(printedBy(call).text).length > 0);

/** What the commands of a row changed on the computer, in order. */
export function computerChanges(
  entry: Pick<TranscriptEntry, 'kind' | 'sent' | 'tools'>,
  settings: readonly SettingHere[],
): readonly ComputerChange[] {
  if (entry.kind !== 'tool' || entry.sent !== undefined) return [];
  const own = settings.filter(here => here.decl.stored !== undefined);
  return (entry.tools ?? []).flatMap(call => {
    const commands = fyCommandsOf(call, 'fy').filter(command => command.words[0] === 'setting');
    const named = new Set<string>();
    const changes = commands.flatMap((command): readonly ComputerChange[] => {
      if (command.state === 'running' || (command.alone && command.state === 'failed')) return [];
      const read = readSettingRequests(
        command.words.slice(2),
        own.map(here => here.decl),
      );
      if (!read.ok) return [];
      for (const { decl } of read.requests) named.add(decl.name);
      const file = read.requests[0]?.decl.stored?.file;
      if (file === undefined || read.requests.some(({ decl }) => decl.stored?.file !== file)) return [];
      const printed = printedBy(call);
      const changed = read.requests.flatMap(request => {
        const here = own.find(each => each.decl === request.decl);
        return here === undefined ? [] : (changedOf(request, here, printed) ?? []);
      });
      return changed.length === 0 ? [] : [{ key: command.key, file, settings: changed }];
    });
    // One command that was read whole is all there was: a line about something else is not its answer.
    return commands.some(command => command.alone) ? changes : [...changes, ...toldChanges(call, own, named)];
  });
}

/** `before`: `null` when the key was not there, absent when the daemon can not say it. */
export interface FileChanged {
  readonly at: string;
  readonly ferret?: string | undefined;
  readonly found?: true | undefined;
  readonly settings: readonly { readonly name: string; readonly before?: string | null | undefined }[];
}

/** The file as this device read it. */
export interface ReadFile {
  readonly root: unknown;
  /** `pending`: a change of it waits for the owner, and is what the text says. `invalid`: its last good version counts. */
  readonly state: string;
  /** The last change of the file, as the daemon tells it (`docs/chat-settings.md`). */
  readonly changed?: FileChanged;
}

export type ChangedState =
  /** The ferret's value is in the file. */
  | 'applied'
  /** The file holds what was there before. */
  | 'back'
  /** Something else is there now. */
  | 'other';

/** Whether `now` is what the ferret set. */
export const isWhatWasSet = ({ value, mark, gone }: ChangedSetting, now: string | undefined): boolean =>
  gone === true
    ? now === undefined
    : now !== undefined && (value === undefined ? settingMark(now) === mark : now === value);

export const stateOfChange = (
  setting: ChangedSetting,
  { root }: ReadFile,
): { readonly state: ChangedState; readonly now: string | undefined } => {
  const { old } = setting;
  const { value: now, absent } = settingInFile(setting.here.decl, root);
  if (isWhatWasSet(setting, now)) return { state: 'applied', now };
  return { state: old !== undefined && (old === null ? absent : now === old) ? 'back' : 'other', now };
};
